// src/jetstream/plugins/cloudfoundry/native_isolation_segments_reads.go
package cloudfoundry

import (
	"net/http"

	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/labstack/echo/v5"
)

// StIsolationSegment is the Stratos-shaped DTO for a CF isolation segment.
type StIsolationSegment struct {
	GUID      string `json:"guid"`
	Name      string `json:"name"`
	CnsiGUID  string `json:"cnsiGuid"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

type StIsolationSegmentsResponse struct {
	Resources    []StIsolationSegment `json:"resources"`
	TotalResults int                  `json:"totalResults"`
}

// getNativeIsolationSegments handles GET /pp/v1/cf/isolation_segments/{cnsiGuid}.
//
// One CAPI page of isolation segments, as the buildpacks list does: the
// caller's per_page and page go upstream verbatim. ?return=counts asks CAPI
// for a single row and answers with the flat {totalResults} envelope.
func (c *CloudFoundrySpecification) getNativeIsolationSegments(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	if cnsiGUID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "cnsiGuid is required")
	}

	userGUID, err := c.getUserGUID(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "could not determine user")
	}

	cfClient, err := newCapiClient(ctx.Request().Context(), c.nativeProxy(), cnsiGUID, userGUID)
	if err != nil {
		return err
	}

	ctx.Response().Header().Set("X-Stratos-Schema-Version", stratosSchemaVersion)

	if ctx.QueryParam("return") == "counts" {
		raw, lerr := cfClient.IsolationSegments().List(ctx.Request().Context(), capi.NewQueryParams().WithPerPage(1))
		if lerr != nil {
			return handleCapiError(ctx, lerr)
		}
		return ctx.JSON(http.StatusOK, StIsolationSegmentsResponse{
			Resources:    []StIsolationSegment{},
			TotalResults: raw.Pagination.TotalResults,
		})
	}

	perPage, page, present := parsePerPageAndPage(ctx)
	params := applyPagingParams(capi.NewQueryParams(), perPage, page, present)
	raw, listErr := cfClient.IsolationSegments().List(ctx.Request().Context(), params)
	if listErr != nil {
		return handleCapiError(ctx, listErr)
	}

	out := make([]StIsolationSegment, 0, len(raw.Resources))
	for _, s := range raw.Resources {
		out = append(out, StIsolationSegment{
			GUID:      s.GUID,
			Name:      s.Name,
			CnsiGUID:  cnsiGUID,
			CreatedAt: s.CreatedAt.Format("2006-01-02T15:04:05Z07:00"),
			UpdatedAt: s.UpdatedAt.Format("2006-01-02T15:04:05Z07:00"),
		})
	}

	return ctx.JSON(http.StatusOK, StratosPagedResponse[StIsolationSegment]{
		Resources:  out,
		Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
	})
}
