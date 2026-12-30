// src/jetstream/plugins/cloudfoundry/native_handlers_test.go
package cloudfoundry

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// mockNativeCFProxy implements nativeCFProxy for handler unit tests.
// Tests spin up an httptest.Server and put its URL into cnsiRecord.APIEndpoint
// so the capi client calls the test server instead of a real CF instance.
//
// proxyRequest, if set, is invoked for DoProxySingleRequestWithToken so
// restageApp's v2 passthrough can be unit-tested without a real CF. If
// nil, DoProxySingleRequestWithToken returns a zero CNSIRequest so the
// tests that don't exercise the v2 path don't need to stub it.
type mockNativeCFProxy struct {
	userID       string
	cnsiRecord   api.CNSIRecord
	tokenRecord  api.TokenRecord
	tokenInfo    *api.JWTUserTokenInfo
	proxyRequest func(cnsiGUID string, token *api.TokenRecord, method, requestURL string, headers http.Header, body []byte) (*api.CNSIRequest, error)
}

func (m *mockNativeCFProxy) GetCNSIRecord(_ string) (api.CNSIRecord, error) {
	return m.cnsiRecord, nil
}

func (m *mockNativeCFProxy) GetCNSITokenRecord(_, _ string) (api.TokenRecord, bool) {
	return m.tokenRecord, true
}

func (m *mockNativeCFProxy) GetSessionStringValue(_ *echo.Context, key string) (string, error) {
	if key == "user_id" {
		return m.userID, nil
	}
	return "", nil
}

func (m *mockNativeCFProxy) RefreshOAuthToken(_ bool, _, _, _, _, _ string) (api.TokenRecord, error) {
	return m.tokenRecord, nil
}

func (m *mockNativeCFProxy) DoProxySingleRequestWithToken(cnsiGUID string, token *api.TokenRecord, method, requestURL string, headers http.Header, body []byte) (*api.CNSIRequest, error) {
	if m.proxyRequest != nil {
		return m.proxyRequest(cnsiGUID, token, method, requestURL, headers, body)
	}
	return &api.CNSIRequest{}, nil
}

func (m *mockNativeCFProxy) GetUserTokenInfo(_ string) (*api.JWTUserTokenInfo, error) {
	if m.tokenInfo != nil {
		return m.tokenInfo, nil
	}
	return &api.JWTUserTokenInfo{UserGUID: "cf-user-default"}, nil
}

// GetHttpClient returns http.DefaultClient for tests — test servers use plain
// HTTP so TLS settings are irrelevant; this satisfies the nativeCFProxy interface.
func (m *mockNativeCFProxy) GetHttpClient(_ bool, _ string) http.Client {
	return *http.DefaultClient
}

// mustParseURL parses a URL and panics on error — for test setup only.
func mustParseURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil {
		panic(err)
	}
	return u
}

func TestGetNativeOrgs(t *testing.T) {
	// Serve CF v3 JSON from a local test server.
	// GET /v3 is required because cfclient.New sets FetchAPILinksOnInit=true.
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/organizations":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 1, "total_pages": 1},
				"resources": []map[string]interface{}{{
					"guid":       "org-guid-1",
					"name":       "My Org",
					"created_at": "2024-01-01T00:00:00Z",
					"updated_at": "2024-01-02T00:00:00Z",
					"metadata":   map[string]interface{}{"labels": map[string]interface{}{"env": "prod"}, "annotations": map[string]interface{}{}},
				}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/orgs/test-cnsi", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID: "user-1",
			cnsiRecord: api.CNSIRecord{
				GUID:        "test-cnsi",
				APIEndpoint: mustParseURL(ts.URL),
			},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeOrgs(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, "1", rec.Header().Get("X-Stratos-Schema-Version"))

	var resp StratosPagedResponse[StOrg]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Equal(t, 1, resp.Pagination.TotalResults)
	assert.Len(t, resp.Resources, 1)
	assert.Equal(t, "org-guid-1", resp.Resources[0].GUID)
	assert.Equal(t, "My Org", resp.Resources[0].Name)
	assert.Equal(t, "active", resp.Resources[0].Status)
	assert.Equal(t, "prod", resp.Resources[0].Labels["env"])
}

func TestGetNativeOrgs_PerPagePassthrough(t *testing.T) {
	// ?per_page=N&page=M should issue a SINGLE bounded /v3/organizations
	// call (no internal multi-page drain) and return a Stratos-shape paged
	// response so the frontend's loadNames doesn't hit the gorouter ceiling
	// on slow CFs with many orgs.
	var orgsListCalls int
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/organizations":
			orgsListCalls++
			perPage := r.URL.Query().Get("per_page")
			require.Equal(t, "2", perPage, "handler must pass through per_page to CAPI")
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{
					"total_results": 5,
					"total_pages":   3,
					"first":         map[string]interface{}{"href": "https://api.test/v3/organizations?page=1&per_page=2"},
					"next":          map[string]interface{}{"href": "https://api.test/v3/organizations?page=2&per_page=2"},
					"last":          map[string]interface{}{"href": "https://api.test/v3/organizations?page=3&per_page=2"},
				},
				"resources": []map[string]interface{}{
					{"guid": "org-1", "name": "First", "created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z"},
					{"guid": "org-2", "name": "Second", "created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/orgs/test-cnsi?per_page=2&page=1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID: "user-1",
			cnsiRecord: api.CNSIRecord{
				GUID:        "test-cnsi",
				APIEndpoint: mustParseURL(ts.URL),
			},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeOrgs(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, 1, orgsListCalls, "per_page path must issue a single CAPI call")

	var resp StratosPagedResponse[StOrg]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Len(t, resp.Resources, 2)
	assert.Equal(t, 5, resp.Pagination.TotalResults)
	assert.Equal(t, "org-1", resp.Resources[0].GUID)
}

func TestGetNativeApps(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "app-1", "name": "App One", "state": "STARTED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-1"}},
						},
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
					},
					{
						"guid": "app-2", "name": "App Two", "state": "STOPPED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-2"}},
						},
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z",
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/test-cnsi", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)

	var resp StratosPagedResponse[StApp]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Equal(t, 2, resp.Pagination.TotalResults)
	assert.Equal(t, "app-1", resp.Resources[0].GUID)
	assert.Equal(t, "STARTED", resp.Resources[0].State)
	assert.Equal(t, "space-1", resp.Resources[0].SpaceGUID)
}

// TestGetNativeApps_DefaultPathIncludesLastRefreshedAt covers the app-wall
// path the frontend actually drains — /pp/v1/cf/apps/{cnsi} with NO
// ?return= param. This handler does its own inline enrichment (not
// composeStAppSummary), so LastRefreshedAt needs its own stamp here
// (#5770 part 2 default-path gap).
func TestGetNativeApps_DefaultPathIncludesLastRefreshedAt(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "app-1", "name": "App One", "state": "STARTED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-1"}},
						},
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
					},
					{
						"guid": "app-2", "name": "App Two", "state": "STOPPED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-1"}},
						},
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z",
					},
				},
			})
		case "/v3/processes":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
				"resources":  []map[string]interface{}{},
			})
		case "/v3/spaces":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
				"resources":  []map[string]interface{}{},
			})
		case "/v3/routes":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
				"resources":  []map[string]interface{}{},
			})
		case "/v3/droplets":
			// app-1 has a STAGED droplet; app-2 never staged.
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 1, "total_pages": 1},
				"resources": []map[string]interface{}{
					{"guid": "d-1", "state": "STAGED", "created_at": "2026-07-15T12:00:00Z",
						"relationships": map[string]interface{}{"app": map[string]interface{}{"data": map[string]interface{}{"guid": "app-1"}}}},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/test-cnsi", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)

	var resp StratosPagedResponse[StApp]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	require.Len(t, resp.Resources, 2)
	assert.Equal(t, "2026-07-15T12:00:00Z", resp.Resources[0].LastRefreshedAt, "app-1 stamped from its STAGED droplet")
	assert.Equal(t, "", resp.Resources[1].LastRefreshedAt, "app-2 never staged: field absent")
}

// TestGetNativeApps_DefaultPathDropletsFetchFailureIsNonFatal confirms the
// default (no ?return=) path's lazily-non-fatal posture: a droplets-fetch
// outage does not error the response, it just leaves LastRefreshedAt
// unset on every row (this path carries no _meta.unavailable/_meta.errors
// tristate signalling — that's reserved for the summary path).
func TestGetNativeApps_DefaultPathDropletsFetchFailureIsNonFatal(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 1, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "app-1", "name": "App One", "state": "STARTED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-1"}},
						},
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
					},
				},
			})
		case "/v3/processes":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
				"resources":  []map[string]interface{}{},
			})
		case "/v3/spaces":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
				"resources":  []map[string]interface{}{},
			})
		case "/v3/routes":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
				"resources":  []map[string]interface{}{},
			})
		case "/v3/droplets":
			w.WriteHeader(http.StatusBadGateway)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/test-cnsi", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.Equal(t, http.StatusOK, rec.Code, "droplets outage must not fail the response")

	var resp StratosPagedResponse[StApp]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	require.Len(t, resp.Resources, 1)
	assert.Equal(t, "app-1", resp.Resources[0].GUID)
	assert.Equal(t, "", resp.Resources[0].LastRefreshedAt, "row just lacks the field, no error surfaced")
	assert.Nil(t, resp.Meta, "default path carries no envelope error tristate")
}

func TestGetNativeApps_PerPagePassthrough(t *testing.T) {
	// ?per_page=N&page=M without ?return= should issue a SINGLE bounded
	// /v3/apps call (no internal multi-page drain) and return a
	// Stratos-shape paged response — used by EndpointDataService.loadDetails
	// for the home card on slow CFs.
	var appsListCalls int
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			appsListCalls++
			perPage := r.URL.Query().Get("per_page")
			require.Equal(t, "3", perPage, "handler must pass through per_page to CAPI")
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{
					"total_results": 9,
					"total_pages":   3,
					"first":         map[string]interface{}{"href": "https://api.test/v3/apps?page=1&per_page=3"},
					"next":          map[string]interface{}{"href": "https://api.test/v3/apps?page=2&per_page=3"},
					"last":          map[string]interface{}{"href": "https://api.test/v3/apps?page=3&per_page=3"},
				},
				"resources": []map[string]interface{}{
					{"guid": "app-1", "name": "First", "state": "STARTED", "created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z"},
					{"guid": "app-2", "name": "Second", "state": "STOPPED", "created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/test-cnsi?per_page=3&page=1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID: "user-1",
			cnsiRecord: api.CNSIRecord{
				GUID:        "test-cnsi",
				APIEndpoint: mustParseURL(ts.URL),
			},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, 1, appsListCalls, "per_page path must issue a single CAPI call")

	var resp StratosPagedResponse[StApp]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Len(t, resp.Resources, 2)
	assert.Equal(t, 9, resp.Pagination.TotalResults)
	assert.Equal(t, "app-1", resp.Resources[0].GUID)
}

func TestGetNativeRouteCount(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/routes":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 42, "total_pages": 1},
				"resources":  []interface{}{},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/routes/test-cnsi", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeRouteCount(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)

	var resp StRoutesResponse
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Equal(t, 42, resp.TotalResults)
}

// getNativeRouteCount must forward ?space_guids= and ?organization_guids=
// to CF v3 via the corresponding filters. CF v3 docs (3.180.0): /v3/routes
// accepts both as comma-delimited filters.
//
// Both branches honor both filters:
//   - Full-list branch: needed by the map-routes picker so it doesn't drain
//     every route on the cnsi when the user only wants routes in one space.
//   - Counts branch: needed by CloudFoundryEndpointService.fetchRouteCount
//     (per-org Routes summary card) after A.#1 retired the V2 ngrx-pagination
//     count helper that previously scoped by orgGuid client-side.
func TestGetNativeRouteCount_SpaceGuidsFilter(t *testing.T) {
	t.Run("counts branch forwards space_guids", func(t *testing.T) {
		var seenQuery string
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/routes":
				seenQuery = r.URL.RawQuery
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 1, "total_pages": 1},
					"resources":  []interface{}{},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/routes/test-cnsi?return=counts&space_guids=space-1", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeRouteCount(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)
		assert.Contains(t, seenQuery, "space_guids=space-1")
		assert.Contains(t, seenQuery, "per_page=1", "counts branch must request per_page=1")
	})

	t.Run("counts branch forwards organization_guids", func(t *testing.T) {
		var seenQuery string
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/routes":
				seenQuery = r.URL.RawQuery
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 9, "total_pages": 1},
					"resources":  []interface{}{},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/routes/test-cnsi?return=counts&organization_guids=org-A", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeRouteCount(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)
		var resp StRoutesResponse
		require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
		assert.Equal(t, 9, resp.TotalResults)
		assert.Contains(t, seenQuery, "organization_guids=org-A")
	})

	t.Run("full-list branch forwards space_guids", func(t *testing.T) {
		var seenQuery string
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/routes":
				seenQuery = r.URL.RawQuery
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 0, "total_pages": 1},
					"resources":  []interface{}{},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/routes/test-cnsi?space_guids=space-1,space-2", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeRouteCount(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)
		assert.Contains(t, seenQuery, "space_guids=space-1%2Cspace-2", "comma-delimited space_guids must be forwarded URL-encoded")
	})

	t.Run("no space_guids = unfiltered drain (legacy)", func(t *testing.T) {
		var seenQuery string
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/routes":
				seenQuery = r.URL.RawQuery
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 0, "total_pages": 1},
					"resources":  []interface{}{},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/routes/test-cnsi", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeRouteCount(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)
		assert.NotContains(t, seenQuery, "space_guids", "absent space_guids must produce unfiltered drain")
	})
}

func TestGetNativeOrgDetail(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/organizations/org-1":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"guid":       "org-1",
				"name":       "My Org",
				"created_at": "2024-01-01T00:00:00Z",
				"updated_at": "2024-01-02T00:00:00Z",
				"metadata":   map[string]interface{}{"labels": map[string]interface{}{"env": "prod"}, "annotations": map[string]interface{}{}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/org/cnsi-1/org-1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "orgGuid", Value: "org-1"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeOrgDetail(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)

	var resp StOrgDetail
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Equal(t, "org-1", resp.GUID)
	assert.Equal(t, "My Org", resp.Name)
	assert.Equal(t, "prod", resp.Labels["env"])
	assert.Equal(t, []StSpace{}, resp.Spaces)
}

// runSpaceDetail calls getNativeSpaceDetail for spaceGUID against a fake CC.
func runSpaceDetail(ccURL, spaceGUID string) (*httptest.ResponseRecorder, error) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1/"+spaceGUID, nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "spaceGuid", Value: spaceGUID}})
	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(ccURL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	return rec, plugin.getNativeSpaceDetail(ctx)
}

func TestGetNativeSpaceDetail(t *testing.T) {
	t.Run("populates allowSsh from features endpoint", func(t *testing.T) {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/spaces/sp-1":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"guid":       "sp-1",
					"name":       "dev",
					"created_at": "2024-01-01T00:00:00Z",
					"updated_at": "2024-01-02T00:00:00Z",
					"relationships": map[string]interface{}{
						"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
					},
				})
			case "/v3/spaces/sp-1/features/ssh":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"name": "ssh", "enabled": true,
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1/sp-1", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "spaceGuid", Value: "sp-1"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeSpaceDetail(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)

		var resp StSpaceDetail
		require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
		assert.Equal(t, "sp-1", resp.GUID)
		assert.Equal(t, "dev", resp.Name)
		assert.Equal(t, "org-1", resp.OrgGUID)
		assert.True(t, resp.AllowSSH)
	})

	// #5670: the space summary's Applications/Routes tiles read appCount/
	// routeCount straight off this payload; without enrichment every space
	// showed 0 (a space with 48 live routes rendered "0 Routes").
	t.Run("enriches app and route counts for the space", func(t *testing.T) {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/spaces/sp-3":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"guid":       "sp-3",
					"name":       "counted",
					"created_at": "2024-01-01T00:00:00Z",
					"updated_at": "2024-01-02T00:00:00Z",
					"relationships": map[string]interface{}{
						"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
					},
				})
			case "/v3/spaces/sp-3/features/ssh":
				json.NewEncoder(w).Encode(map[string]interface{}{"name": "ssh", "enabled": false})
			case "/v3/apps":
				assert.Equal(t, "sp-3", r.URL.Query().Get("space_guids"))
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
					"resources": []map[string]interface{}{
						{"guid": "app-1", "relationships": map[string]interface{}{"space": map[string]interface{}{"data": map[string]interface{}{"guid": "sp-3"}}}},
						{"guid": "app-2", "relationships": map[string]interface{}{"space": map[string]interface{}{"data": map[string]interface{}{"guid": "sp-3"}}}},
					},
				})
			case "/v3/routes":
				assert.Equal(t, "sp-3", r.URL.Query().Get("space_guids"))
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 3, "total_pages": 1},
					"resources": []map[string]interface{}{
						{"guid": "rt-1", "relationships": map[string]interface{}{"space": map[string]interface{}{"data": map[string]interface{}{"guid": "sp-3"}}}},
						{"guid": "rt-2", "relationships": map[string]interface{}{"space": map[string]interface{}{"data": map[string]interface{}{"guid": "sp-3"}}}},
						{"guid": "rt-3", "relationships": map[string]interface{}{"space": map[string]interface{}{"data": map[string]interface{}{"guid": "sp-3"}}}},
					},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1/sp-3", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "spaceGuid", Value: "sp-3"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeSpaceDetail(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)

		var resp StSpaceDetail
		require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
		assert.Equal(t, 2, resp.AppCount)
		assert.Equal(t, 3, resp.RouteCount)
	})

	// A space's counts come from total_results on a per_page=1 list: one small
	// response however many apps or routes it holds, where draining a space
	// with 1500 apps and 1500 routes took six round-trips.
	t.Run("reads counts from per_page=1 total_results", func(t *testing.T) {
		one := func(w http.ResponseWriter, r *http.Request, kind string) {
			assert.Equal(t, "1", r.URL.Query().Get("per_page"), kind)
			assert.Equal(t, "sp-4", r.URL.Query().Get("space_guids"), kind)
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 1500, "total_pages": 1500},
				"resources": []map[string]interface{}{
					{"guid": kind + "-1", "relationships": map[string]interface{}{"space": map[string]interface{}{"data": map[string]interface{}{"guid": "sp-4"}}}},
				},
			})
		}
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/spaces/sp-4":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"guid": "sp-4", "name": "large", "created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
					"relationships": map[string]interface{}{"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}}},
				})
			case "/v3/spaces/sp-4/features/ssh":
				json.NewEncoder(w).Encode(map[string]interface{}{"name": "ssh", "enabled": false})
			case "/v3/apps":
				one(w, r, "app")
			case "/v3/routes":
				one(w, r, "route")
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		rec, err := runSpaceDetail(ts.URL, "sp-4")
		require.NoError(t, err)
		var resp StSpaceDetail
		require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
		assert.Equal(t, 1500, resp.AppCount)
		assert.Equal(t, 1500, resp.RouteCount)
	})

	// The space, its two counts and the ssh feature are independent reads; the
	// page should wait for the slowest, not the sum. Each fake CC read blocks
	// until all four have arrived, so a sequential handler times out.
	t.Run("issues the four CC reads concurrently", func(t *testing.T) {
		var mu sync.Mutex
		arrived := 0
		all := make(chan struct{})
		barrier := func() bool {
			mu.Lock()
			arrived++
			if arrived == 4 {
				close(all)
			}
			mu.Unlock()
			select {
			case <-all:
				return true
			case <-time.After(2 * time.Second):
				return false
			}
		}
		var timedOut atomic.Bool
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path != "/v3" && !barrier() {
				timedOut.Store(true)
			}
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/spaces/sp-5":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"guid": "sp-5", "name": "par", "created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
					"relationships": map[string]interface{}{"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}}},
				})
			case "/v3/spaces/sp-5/features/ssh":
				json.NewEncoder(w).Encode(map[string]interface{}{"name": "ssh", "enabled": true})
			case "/v3/apps", "/v3/routes":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
					"resources":  []map[string]interface{}{},
				})
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		rec, err := runSpaceDetail(ts.URL, "sp-5")
		require.NoError(t, err)
		assert.Equal(t, http.StatusOK, rec.Code)
		assert.False(t, timedOut.Load(), "CC reads were issued one after another")
	})

	t.Run("a missing space is a 404 even with the other reads in flight", func(t *testing.T) {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/apps", "/v3/routes":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"pagination": map[string]interface{}{"total_results": 0, "total_pages": 0},
					"resources":  []map[string]interface{}{},
				})
			default:
				w.WriteHeader(http.StatusNotFound)
				w.Write([]byte(`{"errors":[{"code":40004,"title":"CF-ResourceNotFound","detail":"Space not found"}]}`))
			}
		}))
		defer ts.Close()

		_, err := runSpaceDetail(ts.URL, "sp-gone")
		var he *echo.HTTPError
		require.ErrorAs(t, err, &he)
		assert.Equal(t, http.StatusNotFound, he.Code)
	})

	t.Run("ssh feature failure leaves allowSsh false but succeeds", func(t *testing.T) {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v3":
				w.Write([]byte(`{"links":{}}`))
			case "/v3/spaces/sp-2":
				json.NewEncoder(w).Encode(map[string]interface{}{
					"guid":       "sp-2",
					"name":       "prod",
					"created_at": "2024-01-01T00:00:00Z",
					"updated_at": "2024-01-02T00:00:00Z",
					"relationships": map[string]interface{}{
						"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
					},
				})
			case "/v3/spaces/sp-2/features/ssh":
				w.WriteHeader(http.StatusInternalServerError)
				w.Write([]byte(`{"errors":[{"detail":"boom"}]}`))
			default:
				http.NotFound(w, r)
			}
		}))
		defer ts.Close()

		e := echo.New()
		req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1/sp-2", nil)
		rec := httptest.NewRecorder()
		ctx := e.NewContext(req, rec)
		ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "spaceGuid", Value: "sp-2"}})

		plugin := &CloudFoundrySpecification{
			testProxy: &mockNativeCFProxy{
				userID:      "user-1",
				cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(ts.URL)},
				tokenRecord: api.TokenRecord{AuthToken: "test-token"},
			},
		}

		require.NoError(t, plugin.getNativeSpaceDetail(ctx))
		assert.Equal(t, http.StatusOK, rec.Code)

		var resp StSpaceDetail
		require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
		assert.Equal(t, "sp-2", resp.GUID)
		assert.False(t, resp.AllowSSH)
	})
}

func TestGetNativeOrgSpaces(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/spaces":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "sp-1", "name": "dev",
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
						"relationships": map[string]interface{}{
							"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
						},
					},
					{
						"guid": "sp-2", "name": "prod",
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z",
						"relationships": map[string]interface{}{
							"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/org/cnsi-1/org-1/spaces", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "orgGuid", Value: "org-1"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeOrgSpaces(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)

	var resp StratosPagedResponse[StSpace]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Equal(t, 2, resp.Pagination.TotalResults)
	assert.Equal(t, "sp-1", resp.Resources[0].GUID)
	assert.Equal(t, "dev", resp.Resources[0].Name)
	assert.Equal(t, "org-1", resp.Resources[0].OrgGUID)
}

// TestGetNativeOrgs_OmitsPagingWhenAbsent verifies the V3-default
// passthrough: with no caller-supplied per_page/page, the upstream URL
// has neither key.
func TestGetNativeOrgs_OmitsPagingWhenAbsent(t *testing.T) {
	var sawPerPage, sawPage bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/organizations":
			_, sawPerPage = r.URL.Query()["per_page"]
			_, sawPage = r.URL.Query()["page"]
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/orgs/cnsi-1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

	require.NoError(t, plugin.getNativeOrgs(ctx))
	assert.False(t, sawPerPage, "per_page must be absent on upstream when caller omits it")
	assert.False(t, sawPage, "page must be absent on upstream when caller omits it")
}

// TestGetNativeApps_OmitsPagingWhenAbsent verifies the apps handler is a
// V3-default passthrough when the caller omits per_page/page.
func TestGetNativeApps_OmitsPagingWhenAbsent(t *testing.T) {
	var sawPerPage, sawPage bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			_, sawPerPage = r.URL.Query()["per_page"]
			_, sawPage = r.URL.Query()["page"]
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/cnsi-1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.False(t, sawPerPage)
	assert.False(t, sawPage)
}

// TestGetNativeSpaces_OmitsPagingWhenAbsent verifies the spaces handler
// is a V3-default passthrough when the caller omits per_page/page.
func TestGetNativeSpaces_OmitsPagingWhenAbsent(t *testing.T) {
	var sawPerPage, sawPage bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/spaces":
			_, sawPerPage = r.URL.Query()["per_page"]
			_, sawPage = r.URL.Query()["page"]
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

	require.NoError(t, plugin.getNativeSpaces(ctx))
	assert.False(t, sawPerPage)
	assert.False(t, sawPage)
}

// TestGetNativeOrgSpaces_OmitsPagingWhenAbsent — same contract for the
// per-org spaces endpoint.
func TestGetNativeOrgSpaces_OmitsPagingWhenAbsent(t *testing.T) {
	var sawPerPage, sawPage bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/spaces":
			_, sawPerPage = r.URL.Query()["per_page"]
			_, sawPage = r.URL.Query()["page"]
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/org/cnsi-1/org-1/spaces", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "orgGuid", Value: "org-1"}})

	require.NoError(t, plugin.getNativeOrgSpaces(ctx))
	assert.False(t, sawPerPage)
	assert.False(t, sawPage)
}

// TestGetNativeOrgSpaces_CountsFastPath verifies ?return=counts forwards
// per_page=1 plus the organization_guids filter and returns the flat
// count-shape envelope.
func TestGetNativeOrgSpaces_CountsFastPath(t *testing.T) {
	srv, q := newCountsCapiServer(t, "/v3/spaces", 23, "organization_guids")
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/org/cnsi-1/org-1/spaces?return=counts", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "orgGuid", Value: "org-1"}})

	require.NoError(t, plugin.getNativeOrgSpaces(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, "1", q.PerPage)
	assert.Equal(t, "org-1", q.Filters["organization_guids"])

	var resp StSpacesResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	assert.Equal(t, 23, resp.TotalResults)
	assert.Empty(t, resp.Resources)
}

// TestGetNativeSpaces_OrganizationGuidsFilter verifies the spaces handler
// forwards ?organization_guids=g1,g2 verbatim as the V3 filter — the
// transport piece of the App Wall org-batched name resolver. Skipping
// per-space app/route enrichment is implicit (the resolver only needs
// names) so the test asserts no /v3/apps or /v3/routes traffic happened.
func TestGetNativeSpaces_OrganizationGuidsFilter(t *testing.T) {
	var spacesQuery url.Values
	var sawApps, sawRoutes bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/spaces":
			spacesQuery = r.URL.Query()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "sp-a", "name": "alpha",
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
						"relationships": map[string]interface{}{
							"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
						},
					},
					{
						"guid": "sp-b", "name": "beta",
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z",
						"relationships": map[string]interface{}{
							"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-2"}},
						},
					},
				},
			})
		case "/v3/apps":
			sawApps = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		case "/v3/routes":
			sawRoutes = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1?organization_guids=org-1,org-2&per_page=500&page=1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

	require.NoError(t, plugin.getNativeSpaces(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, "org-1,org-2", spacesQuery.Get("organization_guids"))
	assert.False(t, sawApps, "name-resolution path must skip app-count enrichment")
	assert.False(t, sawRoutes, "name-resolution path must skip route-count enrichment")

	var resp StratosPagedResponse[StSpace]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Len(t, resp.Resources, 2)
	assert.Equal(t, "sp-a", resp.Resources[0].GUID)
	assert.Equal(t, "sp-b", resp.Resources[1].GUID)
}

// TestGetNativeOrgs_EnrichNone verifies that ?enrich=none answers without
// reading the spaces and apps of the orgs, and leaves the counts out, so
// that "not counted" and 0 look different. Without it both are there.
func TestGetNativeOrgs_EnrichNone(t *testing.T) {
	for _, tc := range []struct {
		query  string
		counts bool
	}{
		{"?per_page=500&page=1&enrich=none", false},
		{"?per_page=500&page=1", true},
	} {
		t.Run(tc.query, func(t *testing.T) {
			var sawApps, sawSpaces atomic.Bool
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/v3":
					_, _ = w.Write([]byte(`{"links":{}}`))
				case "/v3/organizations":
					_, _ = w.Write([]byte(`{"pagination":{"total_results":1,"total_pages":1},"resources":[{"guid":"org-1","name":"alpha","created_at":"2024-01-01T00:00:00Z","updated_at":"2024-01-02T00:00:00Z"}]}`))
				case "/v3/spaces":
					sawSpaces.Store(true)
					_, _ = w.Write([]byte(`{"pagination":{"total_results":1,"total_pages":1},"resources":[{"guid":"sp-1","name":"dev","relationships":{"organization":{"data":{"guid":"org-1"}}}}]}`))
				case "/v3/apps":
					sawApps.Store(true)
					_, _ = w.Write([]byte(`{"pagination":{"total_results":2,"total_pages":1},"resources":[{"guid":"a1","relationships":{"space":{"data":{"guid":"sp-1"}}}},{"guid":"a2","relationships":{"space":{"data":{"guid":"sp-1"}}}}]}`))
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			plugin := &CloudFoundrySpecification{
				testProxy: &mockNativeCFProxy{
					userID:      "user-1",
					cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
					tokenRecord: api.TokenRecord{AuthToken: "test-token"},
				},
			}
			rec := httptest.NewRecorder()
			ctx := echo.New().NewContext(httptest.NewRequest(http.MethodGet, "/pp/v1/cf/orgs/cnsi-1"+tc.query, nil), rec)
			ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

			require.NoError(t, plugin.getNativeOrgs(ctx))
			assert.Equal(t, tc.counts, sawApps.Load(), "apps read")
			assert.Equal(t, tc.counts, sawSpaces.Load(), "spaces read")

			var resp struct {
				Resources []map[string]any `json:"resources"`
			}
			require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
			require.Len(t, resp.Resources, 1)
			assert.Equal(t, "alpha", resp.Resources[0]["name"])
			if tc.counts {
				assert.EqualValues(t, 1, resp.Resources[0]["spacesCount"])
				assert.EqualValues(t, 2, resp.Resources[0]["appsCount"])
			} else {
				assert.NotContains(t, resp.Resources[0], "spacesCount")
				assert.NotContains(t, resp.Resources[0], "appsCount")
			}
		})
	}
}

// TestGetNativeSpaces_EnrichNoneSkipsCounts verifies that ?enrich=none
// skips the per-space app/route count enrichment even with no guids
// filter present — the prewarm-drain fast path. The full space list must
// still be returned (the drain uses it as a guid→name catalog); only the
// dead per-space count round-trips are elided.
func TestGetNativeSpaces_EnrichNoneSkipsCounts(t *testing.T) {
	var sawApps, sawRoutes bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/spaces":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "sp-a", "name": "alpha",
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
						"relationships": map[string]interface{}{
							"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-1"}},
						},
					},
					{
						"guid": "sp-b", "name": "beta",
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z",
						"relationships": map[string]interface{}{
							"organization": map[string]interface{}{"data": map[string]interface{}{"guid": "org-2"}},
						},
					},
				},
			})
		case "/v3/apps":
			sawApps = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		case "/v3/routes":
			sawRoutes = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/spaces/cnsi-1?enrich=none&per_page=500&page=1", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

	require.NoError(t, plugin.getNativeSpaces(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.False(t, sawApps, "enrich=none must skip app-count enrichment")
	assert.False(t, sawRoutes, "enrich=none must skip route-count enrichment")

	var resp StratosPagedResponse[StSpace]
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Len(t, resp.Resources, 2, "full space list must still be returned")
	assert.Equal(t, "sp-a", resp.Resources[0].GUID)
	assert.Equal(t, "sp-b", resp.Resources[1].GUID)
}

// TestGetNativeApps_GuidsFilter verifies the apps handler forwards
// ?guids=g1,g2 verbatim as the V3 filter — the transport piece of the
// slice-3 Routes-tab Apps-Attached column resolver. Skipping per-app
// process / space / route enrichment is implicit (the resolver only
// needs names) so the test asserts no /v3/processes, /v3/spaces, or
// /v3/routes traffic happened, and that the response is the flat
// StAppsResponse envelope.
func TestGetNativeApps_GuidsFilter(t *testing.T) {
	var appsQuery url.Values
	var sawProcesses, sawSpaces, sawRoutes bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			_, _ = w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			appsQuery = r.URL.Query()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{
						"guid": "app-1", "name": "App One", "state": "STARTED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-1"}},
						},
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z",
					},
					{
						"guid": "app-2", "name": "App Two", "state": "STOPPED",
						"relationships": map[string]interface{}{
							"space": map[string]interface{}{"data": map[string]interface{}{"guid": "space-2"}},
						},
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z",
					},
				},
			})
		case "/v3/processes":
			sawProcesses = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		case "/v3/spaces":
			sawSpaces = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		case "/v3/routes":
			sawRoutes = true
			_, _ = w.Write([]byte(`{"pagination":{"total_results":0,"total_pages":0,"next":null},"resources":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/cnsi-1?guids=app-1,app-2", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, "app-1,app-2", appsQuery.Get("guids"))
	assert.False(t, sawProcesses, "name-resolution path must skip process enrichment")
	assert.False(t, sawSpaces, "name-resolution path must skip space enrichment")
	assert.False(t, sawRoutes, "name-resolution path must skip route enrichment")

	var resp StAppsResponse
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	assert.Equal(t, 2, resp.TotalResults)
	assert.Len(t, resp.Resources, 2)
	assert.Equal(t, "app-1", resp.Resources[0].GUID)
	assert.Equal(t, "App One", resp.Resources[0].Name)
	assert.Equal(t, "app-2", resp.Resources[1].GUID)
	assert.Equal(t, "App Two", resp.Resources[1].Name)
}

// TestToStApp_LabelsOnlyWhenPresent verifies that an app without labels
// leaves the field out of its JSON row, so the apps list (thousands of rows
// per foundation) carries no empty "labels":{} per app, while an app with
// labels, including an empty value, keeps all of them.
func TestToStApp_LabelsOnlyWhenPresent(t *testing.T) {
	bare, err := json.Marshal(toStApp(capi.App{Resource: capi.Resource{GUID: "app-1"}}, "cnsi-1"))
	require.NoError(t, err)
	assert.NotContains(t, string(bare), `"labels"`)

	empty, err := json.Marshal(toStApp(capi.App{Resource: capi.Resource{GUID: "app-1"}, Metadata: &capi.Metadata{}}, "cnsi-1"))
	require.NoError(t, err)
	assert.NotContains(t, string(empty), `"labels"`)

	team, blank := "platform", ""
	labelled := toStApp(capi.App{Resource: capi.Resource{GUID: "app-1"}, Metadata: &capi.Metadata{
		Labels: map[string]*string{"team": &team, "empty": &blank},
	}}, "cnsi-1")
	assert.Equal(t, map[string]string{"team": "platform", "empty": ""}, labelled.Labels)
}

// TestGetNativeApps_RecentFillsInstancesFromWebProcess covers the home
// page's recent-apps list. A V3 app carries no instance count, so the
// count comes from the web process; without it every app read as having
// 0 instances, which the frontend shows as "Deployed, No Instances".
func TestGetNativeApps_RecentFillsInstancesFromWebProcess(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v3":
			w.Write([]byte(`{"links":{}}`))
		case "/v3/apps":
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 2, "total_pages": 1},
				"resources": []map[string]interface{}{
					{"guid": "app-1", "name": "App One", "state": "STARTED",
						"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-01-02T00:00:00Z"},
					{"guid": "app-2", "name": "App Two", "state": "STOPPED",
						"created_at": "2024-01-03T00:00:00Z", "updated_at": "2024-01-04T00:00:00Z"},
				},
			})
		case "/v3/processes":
			assert.Equal(t, "web", r.URL.Query().Get("types"))
			json.NewEncoder(w).Encode(map[string]interface{}{
				"pagination": map[string]interface{}{"total_results": 1, "total_pages": 1},
				"resources": []map[string]interface{}{
					{"guid": "proc-1", "type": "web", "instances": 2, "memory_in_mb": 64, "disk_in_mb": 128,
						"relationships": map[string]interface{}{"app": map[string]interface{}{"data": map[string]interface{}{"guid": "app-1"}}}},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/pp/v1/cf/apps/test-cnsi?return=recent", nil)
	rec := httptest.NewRecorder()
	ctx := e.NewContext(req, rec)
	ctx.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "test-cnsi"}})

	plugin := &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "test-cnsi", APIEndpoint: mustParseURL(ts.URL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}

	require.NoError(t, plugin.getNativeApps(ctx))
	assert.Equal(t, http.StatusOK, rec.Code)

	var resp StAppsResponse
	require.NoError(t, json.NewDecoder(rec.Body).Decode(&resp))
	require.Len(t, resp.Resources, 2)
	assert.Equal(t, 2, resp.Resources[0].Instances, "app-1 takes its web process's instance count")
	require.NotNil(t, resp.Resources[0].Memory)
	assert.Equal(t, 64, *resp.Resources[0].Memory)
	assert.Equal(t, 0, resp.Resources[1].Instances, "app-2 has no web process")
}
