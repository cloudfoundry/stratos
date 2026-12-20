package cloudfoundry

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// CF returns 50 items unless asked for more. These lists send no per_page and
// need the whole set (#6319).
func TestOrgDomains_LoadEveryPageWithoutPerPage(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/organizations/org-1/domains",
		items: manyItems(60, func(i int) string {
			return fmt.Sprintf(`{"guid":"d-%d","name":"d%d.example.com"}`, i, i)
		}),
		maxPerPage: 50,
	}
	plugin := cf.start(t)

	get := func(query string) StratosPagedResponse[StDomain] {
		rec := httptest.NewRecorder()
		target := "/pp/v1/cf/org/cnsi-1/org-1/private_domains" + query
		c := echo.New().NewContext(httptest.NewRequest(http.MethodGet, target, nil), rec)
		c.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}, {Name: "orgGuid", Value: "org-1"}})
		require.NoError(t, plugin.getNativeOrgDomains(c))
		require.Equal(t, http.StatusOK, rec.Code)
		var resp StratosPagedResponse[StDomain]
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
		return resp
	}

	all := get("")
	require.Equal(t, 60, len(all.Resources))
	assert.Equal(t, "d-59", all.Resources[59].GUID)
	assert.Equal(t, 60, all.Pagination.TotalResults)
	assert.Equal(t, 1, all.Pagination.TotalPages)

	assert.Equal(t, 10, len(get("?per_page=10").Resources), "a caller's own page size still applies")
}

func TestServiceKeys_LoadEveryPageWithoutPerPage(t *testing.T) {
	cf := &pagedCapi{
		path: "/v3/service_credential_bindings",
		items: manyItems(60, func(i int) string {
			return fmt.Sprintf(`{"guid":"k-%d","type":"key"}`, i)
		}),
		maxPerPage: 50,
	}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/service_keys/cnsi-1?service_instance_guids=si-1", plugin.getNativeServiceKeys)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code)
	var resp StratosPagedResponse[json.RawMessage]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Equal(t, 60, len(resp.Resources))
	assert.Equal(t, 60, resp.Pagination.TotalResults)
	assert.Equal(t, 1, resp.Pagination.TotalPages)
	for _, q := range cf.queries {
		assert.Equal(t, "key", q.Get("type"))
		assert.Equal(t, "si-1", q.Get("service_instance_guids"))
	}
}

// The end of a deploy looks its app up by name, so that the size of the space
// does not matter.
func TestGetNativeApps_FiltersByName(t *testing.T) {
	cf := &pagedCapi{path: "/v3/apps", items: []string{`{"guid":"a-1","name":"my app"}`}}
	plugin := cf.start(t)

	rec, err := nativeGet("/pp/v1/cf/apps/cnsi-1?space_guids=space-1&names=my%20app", plugin.getNativeApps)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, rec.Code)
	require.NotEmpty(t, cf.queries)
	assert.Equal(t, "my app", cf.queries[0].Get("names"))
	assert.Equal(t, "space-1", cf.queries[0].Get("space_guids"))
}
