// src/jetstream/plugins/cloudfoundry/native_service_bindings_reads.go
package cloudfoundry

import (
	"context"
	"log/slog"
	"net/http"
	"sort"

	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/labstack/echo/v5"
)

// getAppServiceBindings handles
//
//	GET /pp/v1/cf/apps/{cnsiGuid}/{appGuid}/service_bindings
//
// Returns the app's service-credential bindings (type=app only).
// Drives the app-detail Services tab + the delete-app picker.
//
// Four wire-shape tiers selected by ?return=:
//
//   - counts   — per_page=1 + flat {totalResults} envelope (no resources).
//     Existing legacy shape preserved verbatim — counts probes
//     already wired across the frontend rely on it.
//   - base     — entity fields only; relationship refs are guid-only.
//     One CAPI call per page.
//   - summary  — base + serviceInstance.{name,type} + app.{name?} via
//     the same calls with ?include=app,service_instance.
//     The included resources arrive on the v3 ListResponse
//     via ListResponse[T].Included (per the fork fix in
//     v3.216.4-fix-apps-delete.10).
//   - details  — summary + the service plan and offering of managed
//     instances, resolved by one follow-up service-instances
//     list (v3's binding include only reaches `app,
//     service_instance`). The broker is not filled yet; today
//     details equals summary.
//
// Soft-fail on the include join: a malformed entry is skipped and the
// row falls back to the binding's own name; the response still ships
// rather than 502'ing the whole tab.
func (c *CloudFoundrySpecification) getAppServiceBindings(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	appGUID := ctx.Param("appGuid")
	if cnsiGUID == "" || appGUID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "cnsiGuid and appGuid are required")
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

	mode := parseReturnMode(ctx)

	if mode == ReturnCounts {
		params := capi.NewQueryParams().
			WithPerPage(1).
			WithFilter("app_guids", appGUID).
			WithFilter("type", "app")
		raw, lerr := cfClient.ServiceCredentialBindings().List(ctx.Request().Context(), params)
		if lerr != nil {
			return lerr
		}
		// Legacy flat envelope — preserved for ?return=counts callers.
		return ctx.JSON(http.StatusOK, struct {
			Resources    []StServiceCredentialBinding `json:"resources"`
			TotalResults int                          `json:"totalResults"`
		}{
			Resources:    []StServiceCredentialBinding{},
			TotalResults: raw.Pagination.TotalResults,
		})
	}

	reqCtx := ctx.Request().Context()
	params := capi.NewQueryParams().
		WithFilter("app_guids", appGUID).
		WithFilter("type", "app")
	// summary+ asks v3 to include `app, service_instance` so the joined
	// resources come back inline on the same call.
	if mode == ReturnSummary || mode == ReturnDetails {
		params = params.WithInclude("app", "service_instance")
	}

	rawBindings, page, perPage, listErr := listForCaller(ctx, params,
		func(params *capi.QueryParams) (*capi.ListResponse[capi.ServiceCredentialBinding], error) {
			return cfClient.ServiceCredentialBindings().List(reqCtx, params)
		})
	if listErr != nil {
		return handleCapiError(ctx, listErr)
	}
	bindings := rawBindings.Resources

	// Decode the included joined resources for summary+.
	siByGUID := map[string]capi.ServiceInstance{}
	appByGUID := map[string]capi.App{}
	planByInstance := map[string]instancePlan{}
	if mode == ReturnSummary || mode == ReturnDetails {
		siByGUID, appByGUID = bindingJoinsFromIncluded(rawBindings)
		planByInstance = servicePlansForInstances(reqCtx, cfClient, siByGUID)
	}

	out := make([]StServiceCredentialBinding, 0, len(bindings))
	for _, b := range bindings {
		out = append(out, toStServiceCredentialBinding(b, cnsiGUID, siByGUID, appByGUID, planByInstance, mode))
	}

	return ctx.JSON(http.StatusOK, StratosPagedResponse[StServiceCredentialBinding]{
		Resources:  out,
		Pagination: BuildPaginationMeta(ctx, page, perPage, rawBindings.Pagination.TotalResults),
	})
}

// getServiceInstanceServiceBindings handles
//
//	GET /pp/v1/cf/service_instances/{cnsiGuid}/{instanceGuid}/service_bindings
//
// Inverse of getAppServiceBindings — returns the bindings *attached to a
// service instance* (type=app only). Drives the cf-spaces-service-instances
// table cell that lists the bound apps per service instance row, and the
// detach-apps modal that fans deletes out across the same set.
//
// Same four-tier ?return= contract as getAppServiceBindings:
//
//   - counts   — per_page=1 + flat {totalResults} envelope.
//   - base     — entity fields only.
//   - summary  — base + app.name + serviceInstance.{name,type} via
//     ?include=app,service_instance.
//   - details  — degrades to summary today (no consumer asks for details).
func (c *CloudFoundrySpecification) getServiceInstanceServiceBindings(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	instanceGUID := ctx.Param("instanceGuid")
	if cnsiGUID == "" || instanceGUID == "" {
		return echo.NewHTTPError(http.StatusBadRequest, "cnsiGuid and instanceGuid are required")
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

	mode := parseReturnMode(ctx)

	if mode == ReturnCounts {
		params := capi.NewQueryParams().
			WithPerPage(1).
			WithFilter("service_instance_guids", instanceGUID).
			WithFilter("type", "app")
		raw, lerr := cfClient.ServiceCredentialBindings().List(ctx.Request().Context(), params)
		if lerr != nil {
			return lerr
		}
		return ctx.JSON(http.StatusOK, struct {
			Resources    []StServiceCredentialBinding `json:"resources"`
			TotalResults int                          `json:"totalResults"`
		}{
			Resources:    []StServiceCredentialBinding{},
			TotalResults: raw.Pagination.TotalResults,
		})
	}

	reqCtx := ctx.Request().Context()
	params := capi.NewQueryParams().
		WithFilter("service_instance_guids", instanceGUID).
		WithFilter("type", "app")
	if mode == ReturnSummary || mode == ReturnDetails {
		params = params.WithInclude("app", "service_instance")
	}

	rawBindings, page, perPage, listErr := listForCaller(ctx, params,
		func(params *capi.QueryParams) (*capi.ListResponse[capi.ServiceCredentialBinding], error) {
			return cfClient.ServiceCredentialBindings().List(reqCtx, params)
		})
	if listErr != nil {
		return handleCapiError(ctx, listErr)
	}
	bindings := rawBindings.Resources

	siByGUID := map[string]capi.ServiceInstance{}
	appByGUID := map[string]capi.App{}
	planByInstance := map[string]instancePlan{}
	if mode == ReturnSummary || mode == ReturnDetails {
		siByGUID, appByGUID = bindingJoinsFromIncluded(rawBindings)
		planByInstance = servicePlansForInstances(reqCtx, cfClient, siByGUID)
	}

	out := make([]StServiceCredentialBinding, 0, len(bindings))
	for _, b := range bindings {
		out = append(out, toStServiceCredentialBinding(b, cnsiGUID, siByGUID, appByGUID, planByInstance, mode))
	}

	return ctx.JSON(http.StatusOK, StratosPagedResponse[StServiceCredentialBinding]{
		Resources:  out,
		Pagination: BuildPaginationMeta(ctx, page, perPage, rawBindings.Pagination.TotalResults),
	})
}

// bindingJoinsFromIncluded extracts the `included` block of a
// credential-bindings list (set on summary+ requests via
// ?include=app,service_instance) into guid-keyed service-instance and
// app maps. Soft-fail: a malformed included block logs a warning and
// returns empty maps — rows fall back to the binding's own fields.
func bindingJoinsFromIncluded(list *capi.ListResponse[capi.ServiceCredentialBinding]) (map[string]capi.ServiceInstance, map[string]capi.App) {
	inc, err := capi.ServiceCredentialBindingIncludedFrom(list)
	if err != nil {
		slog.Warn("service_credential_bindings: could not decode the included block", "err", err)
		return map[string]capi.ServiceInstance{}, map[string]capi.App{}
	}
	return keyByGUID(inc.ServiceInstances, func(si capi.ServiceInstance) string { return si.GUID }),
		keyByGUID(inc.Apps, func(a capi.App) string { return a.GUID })
}

// toStServiceCredentialBinding maps a capi.ServiceCredentialBinding onto
// the Stratos-shape DTO at the requested tier. Tier policy mirrors the
// frontend type:
//
//   - base:    guid + cnsiGuid + type + serviceInstance.{guid} +
//     (app.{guid} for type=app) + createdAt
//   - summary: + name + serviceInstance.{name,type} + app.{name?} +
//     servicePlan / serviceOffering (managed instances only)
//   - details: + broker (TODO — not implemented; degrades to summary
//     today).
func toStServiceCredentialBinding(
	b capi.ServiceCredentialBinding,
	cnsiGUID string,
	siByGUID map[string]capi.ServiceInstance,
	appByGUID map[string]capi.App,
	planByInstance map[string]instancePlan,
	mode ReturnMode,
) StServiceCredentialBinding {
	siGUID := relationshipGUID(b.Relationships.ServiceInstance)
	out := StServiceCredentialBinding{
		GUID:            b.GUID,
		CnsiGUID:        cnsiGUID,
		Type:            b.Type,
		ServiceInstance: StServiceInstanceRef{GUID: siGUID},
		CreatedAt:       b.CreatedAt.Format("2006-01-02T15:04:05Z"),
	}
	if b.Relationships.App != nil {
		appGUID := relationshipGUID(*b.Relationships.App)
		if appGUID != "" {
			out.App = &StAppRef{GUID: appGUID}
		}
	}
	if mode == ReturnBase {
		return out
	}

	// summary+ adds the optional fields.
	out.Name = b.Name
	out.UpdatedAt = b.UpdatedAt.Format("2006-01-02T15:04:05Z")

	if si, ok := siByGUID[siGUID]; ok {
		out.ServiceInstance.Name = si.Name
		out.ServiceInstance.Type = si.Type
	}
	// Fall back to the binding's own name when the SI lookup fails so
	// the row still renders something the user can read.
	if out.ServiceInstance.Name == "" {
		out.ServiceInstance.Name = b.Name
	}

	if ip, ok := planByInstance[siGUID]; ok {
		out.ServicePlan = ip.plan
		out.ServiceOffering = ip.offering
	}

	if out.App != nil {
		if app, ok := appByGUID[out.App.GUID]; ok {
			out.App.Name = app.Name
		}
	}
	return out
}

// instancePlan is a managed instance's resolved plan and the plan's
// offering, as shown on the app Services tab.
type instancePlan struct {
	plan     *StServicePlanRef
	offering *StServiceOfferingRef
}

// servicePlansForInstances resolves plan and offering names for the
// managed instances in siByGUID, keyed by instance guid. A binding's
// include reaches only `app, service_instance`, and /v3/service_instances
// rejects ?include=, so one follow-up list uses the same fields[] chain
// as the instances list. User-provided instances have no plan and are
// not looked up. Soft-fail: an error logs a warning and leaves the rows it
// affects without plan and offering.
func servicePlansForInstances(ctx context.Context, cfClient capi.Client, siByGUID map[string]capi.ServiceInstance) map[string]instancePlan {
	out := map[string]instancePlan{}
	guids := make([]string, 0, len(siByGUID))
	for guid, si := range siByGUID {
		if si.Type == "managed" {
			guids = append(guids, guid)
		}
	}
	if len(guids) == 0 {
		return out
	}
	sort.Strings(guids)

	err := forEachGuidChunk("guids", guids, func(chunk []string) error {
		params := applyServiceInstanceIncludeFields(
			capi.NewQueryParams().WithPerPage(len(chunk)).WithFilter("guids", chunk...))
		list, err := cfClient.ServiceInstances().List(ctx, params)
		if err != nil {
			return err
		}
		inc := resolveInstanceIncludes(list, ReturnSummary)
		for _, si := range list.Resources {
			if si.Relationships.ServicePlan == nil {
				continue
			}
			planGUID := relationshipGUID(*si.Relationships.ServicePlan)
			p, ok := inc.plans[planGUID]
			if !ok {
				continue
			}
			free := p.Free
			ip := instancePlan{plan: &StServicePlanRef{GUID: planGUID, Name: p.Name, Free: &free}}
			if og := relationshipGUID(p.Relationships.ServiceOffering); og != "" {
				ip.offering = &StServiceOfferingRef{GUID: og}
				if o, ok := inc.offerings[og]; ok {
					ip.offering.Name = o.Name
				}
			}
			out[si.GUID] = ip
		}
		return nil
	})
	if err != nil {
		slog.Warn("service_credential_bindings: could not look up service plans", "err", err)
	}
	return out
}
