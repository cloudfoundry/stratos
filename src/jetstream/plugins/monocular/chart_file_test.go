package monocular

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/labstack/echo/v5"
)

// A chart file is whatever the chart's publisher wrote. Whatever it holds, it
// is sent with a fixed type, never one guessed from the content.
func TestServeChartFileFixesTheContentType(t *testing.T) {
	const htmlLooking = "<!DOCTYPE html><html><body><script>1</script></body></html>"
	cases := map[string]string{
		"README.md":          "text/plain; charset=UTF-8",
		"values.yaml":        "text/plain; charset=UTF-8",
		"Chart.yaml":         "text/plain; charset=UTF-8",
		"values.schema.json": "application/json",
	}
	folder := t.TempDir()
	for name := range cases {
		if err := os.WriteFile(filepath.Join(folder, name), []byte(htmlLooking), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	e := echo.New()
	for name, want := range cases {
		rec := httptest.NewRecorder()
		c := e.NewContext(httptest.NewRequest(http.MethodGet, "/", nil), rec)
		if err := serveChartFile(c, folder, name); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := rec.Header().Get("Content-Type"); got != want {
			t.Errorf("%s: Content-Type = %q, want %q", name, got, want)
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: no nosniff", name)
		}
		if rec.Body.String() != htmlLooking {
			t.Errorf("%s: body changed", name)
		}
	}
}
