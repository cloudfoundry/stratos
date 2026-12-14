// src/jetstream/plugins/cloudfoundry/native_app_lifecycle_reads.go
package cloudfoundry

import (
	"context"
	"errors"
	"net/http"

	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/labstack/echo/v5"
)

// StLifecycleBuildpack is one buildpack a droplet reports, as CAPI gives it:
// name is the registered buildpack (or the URL of a custom one), buildpackName
// the friendly name the buildpack reported, detectOutput what detect printed.
type StLifecycleBuildpack struct {
	Name          string `json:"name"`
	BuildpackName string `json:"buildpackName,omitempty"`
	DetectOutput  string `json:"detectOutput,omitempty"`
}

// StAppLifecycle is one app's lifecycle facts for the foundation shape
// report: the lifecycle type, what its current droplet was staged with, and
// whether the app pins its buildpacks. An app with no current droplet has no
// buildpacks and takes its stack from the app's own lifecycle data.
type StAppLifecycle struct {
	GUID       string                 `json:"guid"`
	Type       string                 `json:"type"`
	Buildpacks []StLifecycleBuildpack `json:"buildpacks"`
	Stack      string                 `json:"stack,omitempty"`
	Pinned     bool                   `json:"pinned"`
}

// getNativeAppLifecycle handles GET /pp/v1/cf/app_lifecycle/{cnsiGuid}.
//
// Drains /v3/apps and /v3/droplets?current=true server-side and joins them
// by app, so the browser makes one request instead of paging both. The
// current filter needs CF API 3.229.0; an older API rejects it with
// CF-BadQueryParameter, and the drain then runs again without it and gets
// every droplet. The join keeps each app's newest STAGED droplet (by
// created_at, the rule the app summary uses for lastRefreshedAt) whatever
// comes back. Older APIs therefore still answer correctly, but the drain
// pages through all droplets and costs more requests. Takes no query parameters. The reply
// is a single flat envelope, not a page: the drain is the point.
func (c *CloudFoundrySpecification) getNativeAppLifecycle(ctx *echo.Context) error {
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

	reqCtx := ctx.Request().Context()
	apps, err := drainAllApps(reqCtx, cfClient)
	if err != nil {
		return handleCapiError(ctx, err)
	}
	droplets, err := drainCurrentDroplets(reqCtx, cfClient)
	if err != nil {
		return handleCapiError(ctx, err)
	}

	byApp := make(map[string]capi.Droplet, len(droplets))
	for _, d := range droplets {
		if d.Relationships != nil && d.Relationships.App != nil {
			guid := relationshipGUID(*d.Relationships.App)
			if guid == "" || d.State != "STAGED" {
				continue
			}
			if cur, ok := byApp[guid]; !ok || d.CreatedAt.After(cur.CreatedAt) {
				byApp[guid] = d
			}
		}
	}

	out := make([]StAppLifecycle, 0, len(apps))
	for _, a := range apps {
		out = append(out, toStAppLifecycle(a, byApp[a.GUID]))
	}
	return ctx.JSON(http.StatusOK, struct {
		Resources    []StAppLifecycle `json:"resources"`
		TotalResults int              `json:"totalResults"`
	}{Resources: out, TotalResults: len(out)})
}

// toStAppLifecycle joins an app with its current droplet (zero value when it
// has none). Pinned = the app's own lifecycle data lists buildpacks; a
// droplet's buildpacks are what staging used, pinned or detected.
func toStAppLifecycle(app capi.App, droplet capi.Droplet) StAppLifecycle {
	row := StAppLifecycle{GUID: app.GUID, Type: app.Lifecycle.Type, Buildpacks: []StLifecycleBuildpack{}}
	if pins, ok := app.Lifecycle.Data["buildpacks"].([]any); ok {
		row.Pinned = len(pins) > 0
	}
	if droplet.Stack != nil {
		row.Stack = *droplet.Stack
	} else if s, ok := app.Lifecycle.Data["stack"].(string); ok {
		row.Stack = s
	}
	for _, b := range droplet.Buildpacks {
		bp := StLifecycleBuildpack{Name: b.Name, DetectOutput: b.DetectOutput}
		if b.BuildpackName != nil {
			bp.BuildpackName = *b.BuildpackName
		}
		row.Buildpacks = append(row.Buildpacks, bp)
	}
	return row
}

func drainAllApps(ctx context.Context, cfClient capi.Client) ([]capi.App, error) {
	var all []capi.App
	for page := 1; ; page++ {
		params := capi.NewQueryParams().WithPerPage(fullPagePerRequest)
		params.Page = page
		raw, err := listWithRouterFlapRetry(ctx, "app_lifecycle.apps", func() (*capi.ListResponse[capi.App], error) {
			return cfClient.Apps().List(ctx, params)
		})
		if err != nil {
			return nil, err
		}
		all = append(all, raw.Resources...)
		if raw.Pagination.Next == nil || page >= raw.Pagination.TotalPages {
			return all, nil
		}
	}
}

func drainCurrentDroplets(ctx context.Context, cfClient capi.Client) ([]capi.Droplet, error) {
	all, err := drainDroplets(ctx, cfClient, capi.WithDropletCurrent())
	var respErr *capi.ResponseError
	if errors.As(err, &respErr) && respErr.FirstError() != nil && respErr.FirstError().Code == capi.ErrorCodeBadRequest {
		// CF API before 3.229.0: no current filter.
		return drainDroplets(ctx, cfClient)
	}
	return all, err
}

func drainDroplets(ctx context.Context, cfClient capi.Client, opts ...capi.DropletListOption) ([]capi.Droplet, error) {
	var all []capi.Droplet
	for page := 1; ; page++ {
		params := capi.NewQueryParams().WithPerPage(fullPagePerRequest)
		params.Page = page
		raw, err := listWithRouterFlapRetry(ctx, "app_lifecycle.droplets", func() (*capi.ListResponse[capi.Droplet], error) {
			return cfClient.Droplets().List(ctx, params, opts...)
		})
		if err != nil {
			return nil, err
		}
		all = append(all, raw.Resources...)
		if raw.Pagination.Next == nil || page >= raw.Pagination.TotalPages {
			return all, nil
		}
	}
}
