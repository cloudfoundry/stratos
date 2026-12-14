// src/jetstream/plugins/cloudfoundry/native_app_lifecycle_reads_test.go
package cloudfoundry

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func lifecycleTestPlugin(srv *httptest.Server) *CloudFoundrySpecification {
	return &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
}

func lifecycleRequest(plugin *CloudFoundrySpecification) (*httptest.ResponseRecorder, error) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/app_lifecycle/cnsi-1", nil)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.SetPath("/pp/v1/cf/app_lifecycle/:cnsiGuid")
	c.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})
	return rec, plugin.getNativeAppLifecycle(c)
}

// TestGetNativeAppLifecycle_JoinsCurrentDroplets drains apps and the current
// droplets (the current=true filter, across two droplet pages) and returns
// one row per app: lifecycle type, the buildpacks the droplet reports, the
// stack, and whether the app pins its buildpacks.
func TestGetNativeAppLifecycle_JoinsCurrentDroplets(t *testing.T) {
	var currentSeen bool
	capiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			w.Write([]byte(`{
				"pagination": {"total_results": 3, "total_pages": 1, "next": null},
				"resources": [
					{"guid":"app-pinned","name":"a","state":"STARTED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
					 "lifecycle":{"type":"buildpack","data":{"buildpacks":["ruby_buildpack"],"stack":"cflinuxfs4"}},
					 "relationships":{"space":{"data":{"guid":"s1"}}}},
					{"guid":"app-detected","name":"b","state":"STARTED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
					 "lifecycle":{"type":"buildpack","data":{"buildpacks":[],"stack":"cflinuxfs3"}},
					 "relationships":{"space":{"data":{"guid":"s1"}}}},
					{"guid":"app-docker","name":"c","state":"STOPPED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
					 "lifecycle":{"type":"docker","data":{}},
					 "relationships":{"space":{"data":{"guid":"s1"}}}}
				]
			}`))
		case "/v3/droplets":
			currentSeen = r.URL.Query().Get("current") == "true"
			if r.URL.Query().Get("page") == "2" {
				w.Write([]byte(`{
					"pagination": {"total_results": 2, "total_pages": 2, "next": null},
					"resources": [
						{"guid":"d2","state":"STAGED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
						 "lifecycle":{"type":"buildpack","data":{}},"stack":"cflinuxfs3",
						 "buildpacks":[{"name":"staticfile_buildpack","detect_output":"staticfile","buildpack_name":"staticfile"}],
						 "relationships":{"app":{"data":{"guid":"app-detected"}}}}
					]
				}`))
				return
			}
			w.Write([]byte(`{
				"pagination": {"total_results": 2, "total_pages": 2, "next": {"href":"x"}},
				"resources": [
					{"guid":"d1","state":"STAGED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
					 "lifecycle":{"type":"buildpack","data":{}},"stack":"cflinuxfs4",
					 "buildpacks":[{"name":"ruby_buildpack","detect_output":"ruby","buildpack_name":"ruby"}],
					 "relationships":{"app":{"data":{"guid":"app-pinned"}}}}
				]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer capiServer.Close()

	rec, err := lifecycleRequest(lifecycleTestPlugin(capiServer))
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.True(t, currentSeen, "droplets must be filtered to the current ones")

	var resp struct {
		Resources    []StAppLifecycle `json:"resources"`
		TotalResults int              `json:"totalResults"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 3)
	assert.Equal(t, 3, resp.TotalResults)

	byGUID := map[string]StAppLifecycle{}
	for _, r := range resp.Resources {
		byGUID[r.GUID] = r
	}
	pinned := byGUID["app-pinned"]
	assert.Equal(t, "buildpack", pinned.Type)
	assert.True(t, pinned.Pinned)
	assert.Equal(t, "cflinuxfs4", pinned.Stack)
	require.Len(t, pinned.Buildpacks, 1)
	assert.Equal(t, "ruby_buildpack", pinned.Buildpacks[0].Name)
	assert.Equal(t, "ruby", pinned.Buildpacks[0].BuildpackName)
	assert.Equal(t, "ruby", pinned.Buildpacks[0].DetectOutput)

	detected := byGUID["app-detected"]
	assert.False(t, detected.Pinned)
	assert.Equal(t, "cflinuxfs3", detected.Stack)
	require.Len(t, detected.Buildpacks, 1)
	assert.Equal(t, "staticfile_buildpack", detected.Buildpacks[0].Name)

	docker := byGUID["app-docker"]
	assert.Equal(t, "docker", docker.Type)
	assert.Empty(t, docker.Buildpacks, "an app with no current droplet reports no buildpacks")
	assert.Contains(t, rec.Body.String(), `"buildpacks":[]`)
}

func TestGetNativeAppLifecycle_EmptyFoundation(t *testing.T) {
	capiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps", "/v3/droplets":
			w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":1,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer capiServer.Close()

	rec, err := lifecycleRequest(lifecycleTestPlugin(capiServer))
	require.NoError(t, err)
	assert.Contains(t, rec.Body.String(), `"resources":[]`)
}

// TestGetNativeAppLifecycle_KeepsNewestStagedDroplet covers a CAPI that
// ignores the current filter and returns every droplet: the row takes the
// buildpacks of the app's newest STAGED droplet, not an older or FAILED one.
func TestGetNativeAppLifecycle_KeepsNewestStagedDroplet(t *testing.T) {
	droplet := func(guid, state, created, buildpack string) string {
		return `{"guid":"` + guid + `","state":"` + state + `","created_at":"` + created + `","updated_at":"` + created + `",
			"lifecycle":{"type":"buildpack","data":{}},"stack":"cflinuxfs4",
			"buildpacks":[{"name":"` + buildpack + `","detect_output":"x"}],
			"relationships":{"app":{"data":{"guid":"app-1"}}}}`
	}
	capiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			w.Write([]byte(`{"pagination":{"total_results":1,"total_pages":1,"next":null},"resources":[
				{"guid":"app-1","name":"a","state":"STARTED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
				 "lifecycle":{"type":"buildpack","data":{}},"relationships":{"space":{"data":{"guid":"s1"}}}}]}`))
		case "/v3/droplets":
			w.Write([]byte(`{"pagination":{"total_results":3,"total_pages":1,"next":null},"resources":[` +
				droplet("old", "STAGED", "2026-01-01T00:00:00Z", "old_buildpack") + `,` +
				droplet("new", "STAGED", "2026-02-01T00:00:00Z", "new_buildpack") + `,` +
				droplet("bad", "FAILED", "2026-03-01T00:00:00Z", "failed_buildpack") + `]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer capiServer.Close()

	rec, err := lifecycleRequest(lifecycleTestPlugin(capiServer))
	require.NoError(t, err)
	var resp struct {
		Resources []StAppLifecycle `json:"resources"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 1)
	require.Len(t, resp.Resources[0].Buildpacks, 1)
	assert.Equal(t, "new_buildpack", resp.Resources[0].Buildpacks[0].Name)
}

// TestGetNativeAppLifecycle_RetriesWithoutCurrentFilter covers a CAPI older
// than 3.229.0, which rejects the current filter with CF-BadQueryParameter
// (code 10005) rather than ignoring it: the drain retries without the filter
// and the row still takes the newest STAGED droplet.
func TestGetNativeAppLifecycle_RetriesWithoutCurrentFilter(t *testing.T) {
	var rejected, unfiltered int
	capiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			w.Write([]byte(`{"pagination":{"total_results":1,"total_pages":1,"next":null},"resources":[
				{"guid":"app-1","name":"a","state":"STARTED","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z",
				 "lifecycle":{"type":"buildpack","data":{}},"relationships":{"space":{"data":{"guid":"s1"}}}}]}`))
		case "/v3/droplets":
			if r.URL.Query().Has("current") {
				rejected++
				w.WriteHeader(http.StatusBadRequest)
				w.Write([]byte(`{"errors":[{"code":10005,"title":"CF-BadQueryParameter","detail":"The query parameter is invalid: Unknown query parameter(s): 'current'"}]}`))
				return
			}
			unfiltered++
			w.Write([]byte(`{"pagination":{"total_results":1,"total_pages":1,"next":null},"resources":[
				{"guid":"d1","state":"STAGED","created_at":"2026-02-01T00:00:00Z","updated_at":"2026-02-01T00:00:00Z",
				 "lifecycle":{"type":"buildpack","data":{}},"stack":"cflinuxfs4",
				 "buildpacks":[{"name":"go_buildpack","detect_output":"x"}],
				 "relationships":{"app":{"data":{"guid":"app-1"}}}}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer capiServer.Close()

	rec, err := lifecycleRequest(lifecycleTestPlugin(capiServer))
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, 1, rejected, "the filtered drain is tried once")
	assert.Equal(t, 1, unfiltered, "then the drain runs without the filter")
	var resp struct {
		Resources []StAppLifecycle `json:"resources"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 1)
	require.Len(t, resp.Resources[0].Buildpacks, 1)
	assert.Equal(t, "go_buildpack", resp.Resources[0].Buildpacks[0].Name)
}
