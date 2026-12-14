// src/jetstream/plugins/cloudfoundry/native_service_credential_bindings_reads.go
package cloudfoundry

import (
	"net/http"

	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/labstack/echo/v5"
)

// getNativeServiceCredentialBindings handles
//
//	GET /pp/v1/cf/service_credential_bindings/{cnsiGuid}
//
// The foundation-wide binding list; the other binding handlers are scoped to
// one app or one service instance. ?type=app|key is forwarded as the CAPI
// filter (absent = both kinds). ?return=counts asks for a single row and
// answers with the flat {totalResults} envelope. Anything else is one CAPI
// page at the base tier (guids and the app and instance refs, no joins),
// which is all a caller needs to count bindings per app or per instance.
func (c *CloudFoundrySpecification) getNativeServiceCredentialBindings(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	if cnsiGUID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "cnsiGuid is required")
	}
	bindingType := ctx.QueryParam("type")
	if bindingType != "" && bindingType != "app" && bindingType != "key" {
		return echo.NewHTTPError(http.StatusBadRequest, "type must be app or key")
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

	params := capi.NewQueryParams()
	if bindingType != "" {
		params = params.WithFilter("type", bindingType)
	}

	if parseReturnMode(ctx) == ReturnCounts {
		raw, lerr := cfClient.ServiceCredentialBindings().List(ctx.Request().Context(), params.WithPerPage(1))
		if lerr != nil {
			return handleCapiError(ctx, lerr)
		}
		return ctx.JSON(http.StatusOK, struct {
			Resources    []StServiceCredentialBinding `json:"resources"`
			TotalResults int                          `json:"totalResults"`
		}{
			Resources:    []StServiceCredentialBinding{},
			TotalResults: raw.Pagination.TotalResults,
		})
	}

	perPage, page, present := parsePerPageAndPage(ctx)
	raw, listErr := cfClient.ServiceCredentialBindings().List(ctx.Request().Context(), applyPagingParams(params, perPage, page, present))
	if listErr != nil {
		return handleCapiError(ctx, listErr)
	}

	out := make([]StServiceCredentialBinding, 0, len(raw.Resources))
	for _, b := range raw.Resources {
		out = append(out, toStServiceCredentialBinding(b, cnsiGUID, nil, nil, nil, ReturnBase))
	}

	return ctx.JSON(http.StatusOK, StratosPagedResponse[StServiceCredentialBinding]{
		Resources:  out,
		Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
	})
}
