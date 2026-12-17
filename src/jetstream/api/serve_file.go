package api

import (
	"os"
	"path/filepath"

	"github.com/labstack/echo/v5"
)

// ServeFile serves a file that may live outside the process working
// directory.
//
// Echo v4 read the file with os.Open, so any path worked. Echo v5 resolves
// Context.File through echo.Filesystem, which is rooted at the working
// directory and accepts an absolute path only when it lives beneath that
// directory (echo.defaultFS.Open). The Kubernetes chart configures folders
// elsewhere — HELM_CACHE_FOLDER=/helm-cache against WORKDIR /home/stratos —
// so Context.File answered 404 for files that were plainly on disk.
//
// Serving the base name out of the file's own directory restores the v4
// behaviour for every path shape while keeping Echo's own handling (content
// type, modification time, range requests). It is also tighter than v4: the
// read is confined to that one directory.
func ServeFile(c *echo.Context, file string) error {
	dir, base := filepath.Split(file)
	if dir == "" {
		dir = "."
	}
	return c.FileFS(base, os.DirFS(dir))
}

// ServeFileAs is ServeFile with a fixed type. A file whose content comes from
// someone else (a chart's README, say) would otherwise get its type from the
// file extension or, failing that, from its content, and an HTML-looking
// file could be shown as a page on the console's origin. contentType is sent
// as given, with nosniff and a policy that sandboxes the answer. When the
// file cannot be served the headers are removed again, so the error answer
// is typed by the error handler as before.
func ServeFileAs(c *echo.Context, file, contentType string) error {
	h := c.Response().Header()
	h.Set(echo.HeaderContentType, contentType)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set(echo.HeaderContentSecurityPolicy, "default-src 'none'; sandbox")
	if err := ServeFile(c, file); err != nil {
		h.Del(echo.HeaderContentType)
		h.Del("X-Content-Type-Options")
		h.Del(echo.HeaderContentSecurityPolicy)
		return err
	}
	return nil
}
