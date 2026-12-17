package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The UI's nginx files choose a file to serve with try_files. Only $uri may
// be used there: a request-derived variable such as $args is joined into the
// path nginx opens, so it must not appear.
func TestNginxTryFilesUsesOnlyTheURI(t *testing.T) {
	files, err := filepath.Glob("../../deploy/containers/nginx/conf/*.conf")
	if err != nil || len(files) == 0 {
		t.Fatalf("no nginx files found: %v", err)
	}
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, line := range strings.Split(string(data), "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "try_files") {
				continue
			}
			found = true
			if strings.Contains(line, "$args") || strings.Contains(line, "$query_string") || strings.Contains(line, "$request") {
				t.Errorf("%s: try_files uses a request variable: %s", f, line)
			}
			if !strings.Contains(line, "/index.html") {
				t.Errorf("%s: try_files has no app fallback: %s", f, line)
			}
		}
		if !found {
			t.Errorf("%s: no try_files line", f)
		}
	}
}
