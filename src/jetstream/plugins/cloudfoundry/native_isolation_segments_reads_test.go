// src/jetstream/plugins/cloudfoundry/native_isolation_segments_reads_test.go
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

func capiTestPlugin(srvURL string) *CloudFoundrySpecification {
	return &CloudFoundrySpecification{
		testProxy: &mockNativeCFProxy{
			userID:      "user-1",
			cnsiRecord:  api.CNSIRecord{GUID: "cnsi-1", APIEndpoint: mustParseURL(srvURL)},
			tokenRecord: api.TokenRecord{AuthToken: "test-token"},
		},
	}
}

func isolationSegmentsContext(target string) (*echo.Context, *httptest.ResponseRecorder) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, target, nil)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.SetPath("/pp/v1/cf/isolation_segments/:cnsiGuid")
	c.SetPathValues(echo.PathValues{{Name: "cnsiGuid", Value: "cnsi-1"}})
	return c, rec
}

// The shape report only needs how many isolation segments exist, so the
// counts path asks CAPI for one row and reports its total.
func TestGetNativeIsolationSegments_CountsFastPath(t *testing.T) {
	srv, q := newCountsCapiServer(t, "/v3/isolation_segments", 4)
	defer srv.Close()

	c, rec := isolationSegmentsContext("/pp/v1/cf/isolation_segments/cnsi-1?return=counts")
	require.NoError(t, capiTestPlugin(srv.URL).getNativeIsolationSegments(c))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, "1", q.PerPage)

	var resp StIsolationSegmentsResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	assert.Equal(t, 4, resp.TotalResults)
	assert.Empty(t, resp.Resources)
}

func TestGetNativeIsolationSegments_ListsOnePage(t *testing.T) {
	body := []byte(`{
		"pagination": {"total_results": 2, "total_pages": 1, "next": null},
		"resources": [
			{"guid":"is-1","name":"shared","created_at":"2026-04-22T12:00:00Z","updated_at":"2026-04-22T12:00:00Z"},
			{"guid":"is-2","name":"pci","created_at":"2026-04-22T12:05:00Z","updated_at":"2026-04-22T12:06:00Z"}
		]
	}`)
	srv, q := newPagingCapiServer(t, "/v3/isolation_segments", body)
	defer srv.Close()

	c, rec := isolationSegmentsContext("/pp/v1/cf/isolation_segments/cnsi-1?per_page=25&page=1")
	require.NoError(t, capiTestPlugin(srv.URL).getNativeIsolationSegments(c))
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, 1, q.Hits)
	assert.Equal(t, "25", q.PerPage)

	var resp StratosPagedResponse[StIsolationSegment]
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.Len(t, resp.Resources, 2)
	assert.Equal(t, 2, resp.Pagination.TotalResults)
	assert.Equal(t, "is-2", resp.Resources[1].GUID)
	assert.Equal(t, "pci", resp.Resources[1].Name)
	assert.Equal(t, "cnsi-1", resp.Resources[1].CnsiGUID)
}
