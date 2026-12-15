// src/jetstream/plugins/cloudfoundry/native_routes_domain_test.go
package cloudfoundry

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// pagedCapi is a CF API with one paged list. Like CF it returns 50 items a
// page when per_page is absent. maxPerPage lowers the page size further, so a
// test gets several pages from a few items.
type pagedCapi struct {
	path       string
	items      []string
	included   func(page int) string
	maxPerPage int
	failPage   int // this page answers 403

	mu      sync.Mutex
	queries []url.Values
}

func (p *pagedCapi) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path != p.path {
		_, _ = w.Write([]byte(`{"links":{}}`))
		return
	}
	q := r.URL.Query()
	p.mu.Lock()
	p.queries = append(p.queries, q)
	p.mu.Unlock()

	perPage, page := 50, 1
	if v, err := strconv.Atoi(q.Get("per_page")); err == nil {
		perPage = v
	}
	if v, err := strconv.Atoi(q.Get("page")); err == nil {
		page = v
	}
	if p.maxPerPage > 0 {
		perPage = min(perPage, p.maxPerPage)
	}
	if page == p.failPage {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"errors":[{"code":10003,"title":"CF-NotAuthorized","detail":"no"}]}`))
		return
	}
	from := min((page-1)*perPage, len(p.items))
	to := min(from+perPage, len(p.items))
	next := "null"
	if to < len(p.items) {
		next = fmt.Sprintf(`{"href":"%s?page=%d"}`, p.path, page+1)
	}
	included := "{}"
	if p.included != nil {
		included = p.included(page)
	}
	_, _ = fmt.Fprintf(w, `{"pagination":{"total_results":%d,"total_pages":%d,"next":%s},"resources":[%s],"included":%s}`,
		len(p.items), (len(p.items)+perPage-1)/perPage, next, strings.Join(p.items[from:to], ","), included)
}

func (p *pagedCapi) start(t *testing.T) *CloudFoundrySpecification {
	t.Helper()
	srv := httptest.NewServer(p)
	t.Cleanup(srv.Close)
	return &CloudFoundrySpecification{testProxy: &mockNativeCFProxy{
		userID:      "user-1",
		cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srv.URL)},
		tokenRecord: api.TokenRecord{AuthToken: "test-token"},
	}}
}

func nativeGet(target string, handler func(*echo.Context) error) (*httptest.ResponseRecorder, error) {
	rec := httptest.NewRecorder()
	c := echo.New().NewContext(httptest.NewRequest(http.MethodGet, target, nil), rec)
	c.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "appGuid", Value: "app-1"}, {Name: "instanceGuid", Value: "si-1"}})
	return rec, handler(c)
}

func routeJSON(guid, host, domainGUID, url, port string) string {
	return fmt.Sprintf(`{"guid":%q,"host":%q,"path":"","port":%s,"url":%q,"relationships":{"space":{"data":{"guid":"space-1"}},"domain":{"data":{"guid":%q}}}}`,
		guid, host, port, url, domainGUID)
}

const (
	internalDomain = `{"guid":"d-int","name":"apps.internal","internal":true}`
	publicDomain   = `{"guid":"d-pub","name":"example.com","internal":false}`
)

func TestGetAppRoutes_IncludesDomain(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/routes",
		items: []string{
			routeJSON("r-int", "a", "d-int", "a.apps.internal", "null"),
			routeJSON("r-pub", "a", "d-pub", "a.example.com", "null"),
			routeJSON("r-unreadable", "a", "d-other", "a.other.com", "null"),
		},
		included: func(int) string { return `{"domains":[` + internalDomain + `,` + publicDomain + `]}` },
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/apps/cnsi-1/app-1/routes", plugin.getAppRoutes)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code)
	require.NotEmpty(t, cf.queries)
	assert.Equal(t, "domain", cf.queries[0].Get("include"))

	var resp StratosPagedResponse[StRoute]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 3)
	assert.True(t, resp.Resources[0].Internal)
	assert.Equal(t, "apps.internal", resp.Resources[0].DomainName)
	assert.False(t, resp.Resources[1].Internal)
	assert.Equal(t, "example.com", resp.Resources[1].DomainName)
	// CF leaves out a domain the user cannot read.
	assert.False(t, resp.Resources[2].Internal)
	assert.Empty(t, resp.Resources[2].DomainName)
}

// A malformed included block costs the domain facts, not the route list.
func TestGetAppRoutes_MalformedIncludeKeepsRoutes(t *testing.T) {
	cf := &pagedCapi{
		path:     "/v3/routes",
		items:    []string{routeJSON("r-1", "a", "d-int", "a.apps.internal", "null")},
		included: func(int) string { return `{"domains":["nope"]}` },
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/apps/cnsi-1/app-1/routes", plugin.getAppRoutes)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code)
	var resp StratosPagedResponse[StRoute]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 1)
	assert.Empty(t, resp.Resources[0].DomainName)
}

func TestListAllRoutes_DomainOnEveryPage(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/routes",
		items: []string{
			routeJSON("r-1", "a", "d-pub", "a.example.com", "null"),
			routeJSON("r-2", "a", "d-int", "a.apps.internal", "null"),
		},
		maxPerPage: 1,
		included: func(page int) string {
			return `{"domains":[` + []string{publicDomain, internalDomain}[page-1] + `]}`
		},
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/routes/cnsi-1", plugin.getNativeRouteCount)
	require.NoError(t, err)
	var resp StRoutesResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 2)
	assert.Equal(t, "example.com", resp.Resources[0].DomainName)
	assert.Equal(t, "apps.internal", resp.Resources[1].DomainName)
	assert.True(t, resp.Resources[1].Internal)
}

func TestFetchAppRoutesForDetail_PortAndInternal(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/routes",
		items: []string{
			routeJSON("r-tcp", "", "d-pub", "example.com:4040", "4040"),
			routeJSON("r-int", "a", "d-int", "a.apps.internal", "null"),
		},
		included: func(int) string { return `{"domains":[` + internalDomain + `,` + publicDomain + `]}` },
	}
	plugin := cf.start(t)
	client, err := newCapiClient(context.Background(), plugin.nativeProxy(), "cnsi-1", "user-1")
	require.NoError(t, err)

	routes, err := fetchAppRoutesForDetail(context.Background(), client, "app-1")
	require.NoError(t, err)
	require.Len(t, routes, 2)
	require.NotNil(t, routes[0].Port)
	assert.Equal(t, 4040, *routes[0].Port)
	assert.False(t, routes[0].Internal)
	assert.Nil(t, routes[1].Port)
	assert.True(t, routes[1].Internal)
}

func manyItems(n int, item func(i int) string) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = item(i)
	}
	return out
}

// CF returns 50 routes unless asked for more. The delete wizard and the
// Routes tab send no per_page, and need every route of the app (#6316).
func TestGetAppRoutes_LoadsEveryPageWithoutPerPage(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/routes",
		items: manyItems(60, func(i int) string {
			return routeJSON(fmt.Sprintf("r-%d", i), "a", "d-pub", "a.example.com", "null")
		}),
		maxPerPage: 50,
		// Only the second page has the domain.
		included: func(page int) string { return []string{`{}`, `{"domains":[` + publicDomain + `]}`}[page-1] },
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/apps/cnsi-1/app-1/routes", plugin.getAppRoutes)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code)
	var resp StratosPagedResponse[StRoute]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Equal(t, 60, len(resp.Resources))
	assert.Equal(t, "r-59", resp.Resources[59].GUID)
	assert.Equal(t, "example.com", resp.Resources[59].DomainName)
	assert.Equal(t, 60, resp.Pagination.TotalResults)
	assert.Equal(t, 1, resp.Pagination.TotalPages)
	assert.Nil(t, resp.Pagination.Next)
}

// bindingsCapi has 60 bindings. Each page of the include names the first
// service instance of that page.
func bindingsCapi() *pagedCapi {
	return &pagedCapi{
		path: "/v3/service_credential_bindings",
		items: manyItems(60, func(i int) string {
			return fmt.Sprintf(`{"guid":"b-%d","type":"app","relationships":{"app":{"data":{"guid":"app-1"}},"service_instance":{"data":{"guid":"si-%d"}}}}`, i, i)
		}),
		maxPerPage: 50,
		included: func(page int) string {
			return fmt.Sprintf(`{"service_instances":[{"guid":"si-%d","name":"instance-%d","type":"user-provided"}]}`, (page-1)*50, (page-1)*50)
		},
	}
}

func TestServiceBindings_LoadEveryPageWithoutPerPage(t *testing.T) {
	for name, tc := range map[string]struct {
		target  string
		handler func(*CloudFoundrySpecification) func(*echo.Context) error
	}{
		"app": {
			"/pp/v1/cf/apps/cnsi-1/app-1/service_bindings?return=summary",
			func(c *CloudFoundrySpecification) func(*echo.Context) error { return c.getAppServiceBindings },
		},
		"service instance": {
			"/pp/v1/cf/service_instances/cnsi-1/si-1/service_bindings?return=summary",
			func(c *CloudFoundrySpecification) func(*echo.Context) error {
				return c.getServiceInstanceServiceBindings
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			plugin := bindingsCapi().start(t)
			rec, err := nativeGet(tc.target, tc.handler(plugin))
			require.NoError(t, err)
			require.Equal(t, http.StatusOK, rec.Code)
			var resp StratosPagedResponse[StServiceCredentialBinding]
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
			require.Equal(t, 60, len(resp.Resources))
			assert.Equal(t, "instance-0", resp.Resources[0].ServiceInstance.Name)
			assert.Equal(t, "instance-50", resp.Resources[50].ServiceInstance.Name)
			assert.Equal(t, 60, resp.Pagination.TotalResults)
			assert.Equal(t, 1, resp.Pagination.TotalPages)
		})
	}
}

// A short list would look complete, and the delete wizard would leave the
// missing routes behind.
func TestGetAppRoutes_FailedPageIsAnError(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/routes",
		items: manyItems(2, func(i int) string {
			return routeJSON(fmt.Sprintf("r-%d", i), "a", "d-pub", "a.example.com", "null")
		}),
		maxPerPage: 1,
		failPage:   2,
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/apps/cnsi-1/app-1/routes", plugin.getAppRoutes)
	require.NoError(t, err)
	assert.Equal(t, http.StatusForbidden, rec.Code)
}

func TestGetAppRoutes_RespectsThePageLimit(t *testing.T) {
	original := maxDrainPages
	t.Cleanup(func() { maxDrainPages = original })
	maxDrainPages = 2
	cf := &pagedCapi{
		path: "/v3/routes",
		items: manyItems(3, func(i int) string {
			return routeJSON(fmt.Sprintf("r-%d", i), "a", "d-pub", "a.example.com", "null")
		}),
		maxPerPage: 1,
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/apps/cnsi-1/app-1/routes", plugin.getAppRoutes)
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadGateway, rec.Code)
	assert.Len(t, cf.queries, 1)
}

// An app can have more managed instances than fit in one URL.
func TestServicePlansForInstances_SplitsTheGuidFilter(t *testing.T) {
	original := guidChunkSetting
	t.Cleanup(func() { guidChunkSetting = original })
	guidChunkSetting = "2"
	cf := &pagedCapi{path: "/v3/service_instances"}
	plugin := cf.start(t)
	client, err := newCapiClient(context.Background(), plugin.nativeProxy(), "cnsi-1", "user-1")
	require.NoError(t, err)

	instances := map[string]capi.ServiceInstance{}
	for i := range 5 {
		instances[fmt.Sprintf("si-%d", i)] = capi.ServiceInstance{Type: "managed"}
	}
	servicePlansForInstances(context.Background(), client, instances)

	var sizes []int
	for _, q := range cf.queries {
		sizes = append(sizes, len(strings.Split(q.Get("guids"), ",")))
	}
	assert.Equal(t, []int{2, 2, 1}, sizes)
}
