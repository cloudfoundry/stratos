package cfapppush

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/mholt/archives"
)

// unarchive extracts the archive at src into dst. Entries (and symlink
// targets) that would resolve outside dst are rejected (Zip Slip). The
// number of entries and the total extracted size are limited.
//
// Every write goes through an os.Root on dst, so the operating system, not
// a lexical check, keeps a path inside dst even when an earlier entry made
// a symlink. An entry that would be written below a symlink is refused, and
// once the whole archive is out, every symlink in it is resolved and the
// archive is refused if one leads outside dst. That check runs after
// extraction so it does not depend on the order of the entries.
func unarchive(src, dst string, limits uploadLimits) error {
	root, err := os.OpenRoot(dst)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	if err := extractInto(root, src, limits); err != nil {
		return err
	}
	return checkSymlinksStayInside(root)
}

func extractInto(root *os.Root, src string, limits uploadLimits) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()

	ctx := context.Background()
	format, input, err := archives.Identify(ctx, src, f)
	if err != nil {
		return err
	}
	extractor, ok := format.(archives.Extractor)
	if !ok {
		return fmt.Errorf("unsupported archive format: %s", format.Extension())
	}

	budget := &byteBudget{left: limits.MaxBytes}
	var entries int64
	return extractor.Extract(ctx, input, func(ctx context.Context, entry archives.FileInfo) error {
		if entries++; entries > limits.MaxFiles {
			return fmt.Errorf("the archive has more than %d entries", limits.MaxFiles)
		}
		name := filepath.FromSlash(entry.NameInArchive)
		if !filepath.IsLocal(name) {
			return fmt.Errorf("archive entry escapes extraction directory: %s", entry.NameInArchive)
		}
		if err := refuseSymlinkBelow(root, name); err != nil {
			return err
		}

		switch {
		case entry.IsDir():
			return root.MkdirAll(name, dirMode(entry.Mode().Perm()))
		case entry.LinkTarget != "":
			link := filepath.FromSlash(entry.LinkTarget)
			if filepath.IsAbs(link) || filepath.VolumeName(link) != "" || strings.HasPrefix(entry.LinkTarget, "/") ||
				strings.HasPrefix(entry.LinkTarget, `\`) ||
				!filepath.IsLocal(filepath.Join(filepath.Dir(name), link)) {
				return fmt.Errorf("archive symlink escapes extraction directory: %s -> %s", entry.NameInArchive, entry.LinkTarget)
			}
			if err := root.MkdirAll(filepath.Dir(name), 0700); err != nil {
				return err
			}
			return root.Symlink(link, name)
		default:
			if err := root.MkdirAll(filepath.Dir(name), 0700); err != nil {
				return err
			}
			if fi, err := root.Lstat(name); err == nil && fi.Mode()&fs.ModeSymlink != 0 {
				return fmt.Errorf("archive entry replaces a symlink: %s", entry.NameInArchive)
			}
			mode := entry.Mode().Perm()
			// A zero mode means the archive entry recorded no permission
			// bits; fall back to owner read/write.
			if mode == 0 {
				mode = 0600
			}
			out, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
			if err != nil {
				return err
			}
			in, err := entry.Open()
			if err != nil {
				// Join rather than drop the close error - the open failure
				// matters more, but a failed close is still worth surfacing
				return errors.Join(err, out.Close())
			}
			defer func() { _ = in.Close() }()
			err = budget.copyWithin(out, in)
			// Close errors on a written file can mean lost data - don't drop them
			if closeErr := out.Close(); err == nil {
				err = closeErr
			}
			return err
		}
	})
}

// dirMode ensures extracted directories remain writable during extraction.
func dirMode(perm os.FileMode) os.FileMode {
	if perm == 0 {
		return 0700
	}
	return perm | 0700
}

// refuseSymlinkBelow reports an error when a folder that name lies in is a
// symlink already on disk. name is local (filepath.IsLocal).
func refuseSymlinkBelow(root *os.Root, name string) error {
	parts := strings.Split(filepath.ToSlash(filepath.Clean(name)), "/")
	for i := 1; i < len(parts); i++ {
		prefix := filepath.FromSlash(strings.Join(parts[:i], "/"))
		fi, err := root.Lstat(prefix)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if fi.Mode()&fs.ModeSymlink != 0 {
			return fmt.Errorf("archive entry is below a symlink: %s", name)
		}
	}
	return nil
}

// checkSymlinksStayInside resolves every symlink the archive made, with the
// root confining the lookup, and refuses the archive if one leads outside it
// (or loops). A link whose target is not there is allowed: it points inside,
// to something the archive does not hold.
func checkSymlinksStayInside(root *os.Root) error {
	return fs.WalkDir(root.FS(), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&fs.ModeSymlink == 0 {
			return nil
		}
		if _, err := root.Stat(filepath.FromSlash(p)); err != nil &&
			!errors.Is(err, fs.ErrNotExist) && !errors.Is(err, syscall.ENOTDIR) {
			return fmt.Errorf("archive symlink leads outside the extraction directory: %s", p)
		}
		return nil
	})
}
