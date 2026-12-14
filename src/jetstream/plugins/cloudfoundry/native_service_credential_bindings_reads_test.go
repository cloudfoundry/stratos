// src/jetstream/plugins/cloudfoundry/native_service_credential_bindings_reads_test.go
package cloudfoundry

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func credentialBindingsContext(target string) (*echo.Context, *httptest.ResponseRecorder) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, target, nil)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.SetPath("/pp/v1/cf/service_credential_bindings/:cnsiGuid")
	c.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})
	return c, rec
}

// The foundation-wide count has no type filter unless the caller passes one.
func TestGetNativeServiceCredentialBindings_CountsFastPath(t *testing.T) {
	srv, q := newCountsCapiServer(t, "/v3/service_credential_bindings", 31, "type")
	defer srv.Close()

	c, rec := credentialBindingsContext("/pp/v1/cf/service_credential_bindings/cnsi-1?return=counts")
	require.NoError(t, capiTestPlugin(srv.URL).getNativeServiceCredentialBindings(c))
	assert.Equal(t, "1", q.PerPage)
	assert.Equal(t, "", q.Filters["type"])

	var resp struct {
		TotalResults int `json:"totalResults"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	assert.Equal(t, 31, resp.TotalResults)
}

func TestGetNativeServiceCredentialBindings_ListForwardsTypeAndPaging(t *testing.T) {
	body := []byte(`{
		"pagination": {"total_results": 1, "total_pages": 1, "next": null},
		"resources": [{
			"guid":"b-1","type":"app",
			"created_at":"2026-04-22T12:00:00Z","updated_at":"2026-04-22T12:00:00Z",
			"relationships":{
				"app":{"data":{"guid":"app-1"}},
				"service_instance":{"data":{"guid":"si-1"}}
			}
		}]
	}`)
	srv, q := newPagingCapiServer(t, "/v3/service_credential_bindings", body)
	defer srv.Close()

	c, rec := credentialBindingsContext("/pp/v1/cf/service_credential_bindings/cnsi-1?type=app&per_page=500&page=1")
	require.NoError(t, capiTestPlugin(srv.URL).getNativeServiceCredentialBindings(c))
	assert.Equal(t, 1, q.Hits)
	assert.Equal(t, "500", q.PerPage)

	var resp StratosPagedResponse[StServiceCredentialBinding]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 1)
	assert.Equal(t, "app-1", resp.Resources[0].App.GUID)
	assert.Equal(t, "si-1", resp.Resources[0].ServiceInstance.GUID)
	assert.Equal(t, 1, resp.Pagination.TotalResults)
}

// Only the two CAPI binding kinds pass through; anything else is refused
// before a request goes upstream.
func TestGetNativeServiceCredentialBindings_RejectsUnknownType(t *testing.T) {
	c, _ := credentialBindingsContext("/pp/v1/cf/service_credential_bindings/cnsi-1?type=route&return=counts")
	err := capiTestPlugin("http://127.0.0.1:1").getNativeServiceCredentialBindings(c)
	var he *echo.HTTPError
	require.ErrorAs(t, err, &he)
	assert.Equal(t, http.StatusBadRequest, he.Code)
}
