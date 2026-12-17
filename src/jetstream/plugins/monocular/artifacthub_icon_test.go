package monocular

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"testing"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

type iconProxy struct{ api.PortalProxy }

func (iconProxy) Env() *env.VarSet { return env.NewVarSet() }

// serveCachedIcon runs artifactHubGetIcon against an icon that is already
// cached, so nothing is fetched: portalProxy has no HTTP client and a fetch
// would panic. The stored type file is what an earlier version wrote from
// Artifact Hub's answer.
func serveCachedIcon(t *testing.T, storedType string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	m := &Monocular{CacheFolder: t.TempDir(), portalProxy: iconProxy{}}
	const guid, repo, name, version = "endpoint", "repo", "chart", "1.0.0"

	folder := m.ahChartCacheFolder(guid, repo, name, version)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path.Join(folder, "icon"), body, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path.Join(folder, "icon.type"), []byte(storedType), 0o644); err != nil {
		t.Fatal(err)
	}

	c := echo.New().NewContext(httptest.NewRequest(http.MethodGet, "/", nil), httptest.NewRecorder())
	c.SetPathValues(echo.PathValues{
		{Name: "guid", Value: guid}, {Name: "repo", Value: repo},
		{Name: "name", Value: name}, {Name: "version", Value: version},
	})
	if err := m.artifactHubGetIcon(c); err != nil {
		t.Fatal(err)
	}
	return c.Response().(interface{ Unwrap() http.ResponseWriter }).Unwrap().(*httptest.ResponseRecorder)
}

// A cached icon is sent with a type worked out from its bytes, whatever type
// Artifact Hub sent when it was downloaded.
func TestArtifactHubIconIgnoresTheUpstreamType(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n" + "0000000000")
	rec := serveCachedIcon(t, "text/html", png)
	if got := rec.Header().Get("Content-Type"); got != "image/png" {
		t.Errorf("Content-Type = %q, want image/png", got)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Content-Security-Policy") == "" {
		t.Errorf("missing nosniff or CSP: %v", rec.Header())
	}
}

// A cached file that is not an image gets the placeholder, not its own bytes.
func TestArtifactHubIconRefusesNonImage(t *testing.T) {
	rec := serveCachedIcon(t, "image/png", []byte("<html><script>1</script></html>"))
	if rec.Code != http.StatusTemporaryRedirect {
		t.Errorf("status = %d, want a redirect to the placeholder", rec.Code)
	}
}
