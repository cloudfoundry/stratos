package cfapppush

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeZip(t *testing.T, entries map[string]string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.zip")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := zip.NewWriter(f)
	for name, content := range entries {
		fw, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fw.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestUnarchiveZip(t *testing.T) {
	src := writeZip(t, map[string]string{
		"manifest.yml":   "applications: []",
		"app/index.html": "<html></html>",
	})
	dst := t.TempDir()
	if err := unarchive(src, dst, defaultUploadLimits()); err != nil {
		t.Fatalf("unarchive failed: %v", err)
	}
	got, err := os.ReadFile(filepath.Join(dst, "app", "index.html"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "<html></html>" {
		t.Fatalf("unexpected content: %q", got)
	}
}

func TestUnarchiveTarGz(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.tar.gz")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	gw := gzip.NewWriter(f)
	tw := tar.NewWriter(gw)
	content := "applications: []"
	if err := tw.WriteHeader(&tar.Header{Name: "manifest.yml", Mode: 0644, Size: int64(len(content))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write([]byte(content)); err != nil {
		t.Fatal(err)
	}
	for _, c := range []interface{ Close() error }{tw, gw, f} {
		if err := c.Close(); err != nil {
			t.Fatal(err)
		}
	}

	dst := t.TempDir()
	if err := unarchive(path, dst, defaultUploadLimits()); err != nil {
		t.Fatalf("unarchive failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dst, "manifest.yml")); err != nil {
		t.Fatal(err)
	}
}

func TestUnarchiveRejectsZipSlip(t *testing.T) {
	src := writeZip(t, map[string]string{
		"../evil.txt": "escaped",
	})
	dst := t.TempDir()
	err := unarchive(src, dst, defaultUploadLimits())
	if err == nil || !strings.Contains(err.Error(), "escapes extraction directory") {
		t.Fatalf("expected zip-slip rejection, got: %v", err)
	}
	if _, statErr := os.Stat(filepath.Join(filepath.Dir(dst), "evil.txt")); statErr == nil {
		t.Fatal("zip-slip entry was written outside extraction directory")
	}
}

func TestUnarchiveRejectsEscapingSymlink(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.tar")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	tw := tar.NewWriter(f)
	if err := tw.WriteHeader(&tar.Header{
		Name:     "link",
		Typeflag: tar.TypeSymlink,
		Linkname: "../../etc/passwd",
		Mode:     0777,
	}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []interface{ Close() error }{tw, f} {
		if err := c.Close(); err != nil {
			t.Fatal(err)
		}
	}

	dst := t.TempDir()
	err = unarchive(path, dst, defaultUploadLimits())
	if err == nil || !strings.Contains(err.Error(), "escapes extraction directory") {
		t.Fatalf("expected symlink rejection, got: %v", err)
	}
}

type tarEntry struct {
	name, link, body string
	dir              bool
}

func writeTar(t *testing.T, entries []tarEntry) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.tar")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	tw := tar.NewWriter(f)
	for _, e := range entries {
		h := &tar.Header{Name: e.name, Mode: 0755}
		switch {
		case e.dir:
			h.Typeflag = tar.TypeDir
		case e.link != "":
			h.Typeflag = tar.TypeSymlink
			h.Linkname = e.link
		default:
			h.Typeflag = tar.TypeReg
			h.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if h.Typeflag == tar.TypeReg {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, c := range []interface{ Close() error }{tw, f} {
		if err := c.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

// Links that each stay inside on their own can be chained to climb out of
// the folder: a/b -> .. leaves a/, then up -> a/b/.. leaves the folder. The
// archive is refused and nothing is written outside.
func TestUnarchiveRefusesAChainOfLinksThatLeavesTheFolder(t *testing.T) {
	for name, entries := range map[string][]tarEntry{
		"chain": {
			{name: "a/", dir: true},
			{name: "a/b", link: ".."},
			{name: "up", link: "a/b/.."},
			{name: "manifest.yml", link: "up/../outside.yml"},
		},
		"link to a link that climbs": {
			{name: "d/", dir: true},
			{name: "d/l1", link: ".."},
			{name: "l2", link: "d/l1/.."},
		},
	} {
		parent := t.TempDir()
		dst := filepath.Join(parent, "dst")
		if err := os.Mkdir(dst, 0o700); err != nil {
			t.Fatal(err)
		}
		err := unarchive(writeTar(t, entries), dst, defaultUploadLimits())
		if err == nil {
			t.Errorf("%s: expected the archive to be refused", name)
		}
		if _, statErr := os.Stat(filepath.Join(parent, "outside.yml")); statErr == nil {
			t.Errorf("%s: a file was written outside the folder", name)
		}
	}
}

// An entry below a symlink that is already on disk is refused, in either
// order of the entries.
func TestUnarchiveRefusesAnEntryBelowASymlink(t *testing.T) {
	src := writeTar(t, []tarEntry{
		{name: "real/", dir: true},
		{name: "alias", link: "real"},
		{name: "alias/file.txt", body: "x"},
	})
	err := unarchive(src, t.TempDir(), defaultUploadLimits())
	if err == nil || !strings.Contains(err.Error(), "below a symlink") {
		t.Fatalf("expected a refusal, got: %v", err)
	}
}

// A file entry never writes through a link made earlier in the archive.
func TestUnarchiveRefusesToReplaceASymlinkWithAFile(t *testing.T) {
	src := writeTar(t, []tarEntry{
		{name: "manifest.yml", link: "elsewhere.yml"},
		{name: "manifest.yml", body: "applications: []"},
	})
	dst := t.TempDir()
	if err := unarchive(src, dst, defaultUploadLimits()); err == nil {
		t.Fatal("expected a refusal")
	}
	if _, err := os.Stat(filepath.Join(dst, "elsewhere.yml")); err == nil {
		t.Fatal("the file was written through the link")
	}
}

// Harmless archives are accepted whatever the order of the entries: links
// that stay inside, to something listed later, to nothing, or across a
// folder that goes up and down again.
func TestUnarchiveAcceptsInsideLinksInAnyOrder(t *testing.T) {
	entries := []tarEntry{
		{name: "share", link: "lib/../data"},
		{name: "later", link: "target.txt"},
		{name: "dangling", link: "not-in-archive.txt"},
		{name: "lib/", dir: true},
		{name: "data/", dir: true},
		{name: "data/f.txt", body: "ok"},
		{name: "target.txt", body: "t"},
		{name: "lib/up", link: "../data"},
	}
	dst := t.TempDir()
	if err := unarchive(writeTar(t, entries), dst, defaultUploadLimits()); err != nil {
		t.Fatalf("a harmless archive was refused: %v", err)
	}
	got, err := os.ReadFile(filepath.Join(dst, "share", "f.txt"))
	if err != nil || string(got) != "ok" {
		t.Fatalf("link not usable: %q, %v", got, err)
	}
}

// A link target that begins with a separator is refused as an absolute path,
// whatever the platform makes of it.
func TestUnarchiveRefusesRootRelativeLinkTarget(t *testing.T) {
	src := writeTar(t, []tarEntry{{name: "manifest.yml", link: "/ProgramData/x/evil.yml"}})
	err := unarchive(src, t.TempDir(), defaultUploadLimits())
	if err == nil || !strings.Contains(err.Error(), "escapes extraction directory") {
		t.Fatalf("got: %v", err)
	}
}
