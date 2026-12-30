// src/jetstream/plugins/cloudfoundry/native_handlers.go
package cloudfoundry

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/fivetwenty-io/capi/v3/pkg/capi"
	"github.com/fivetwenty-io/capi/v3/pkg/cfclient"
	"github.com/labstack/echo/v5"
	"golang.org/x/sync/errgroup"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

const stratosSchemaVersion = "1"

// nativeCFProxy is the narrow set of portal-proxy operations the native handlers need.
// Defined as an interface so tests can provide a stub without implementing all of api.PortalProxy.
type nativeCFProxy interface {
	GetCNSIRecord(guid string) (api.CNSIRecord, error)
	GetCNSITokenRecord(cnsiGUID string, userGUID string) (api.TokenRecord, bool)
	GetSessionStringValue(ctx *echo.Context, key string) (string, error)
	RefreshOAuthToken(skipSSLValidation bool, cnsiGUID, userGUID, client, clientSecret, tokenEndpoint string) (api.TokenRecord, error)
	DoProxySingleRequestWithToken(cnsiGUID string, token *api.TokenRecord, method, requestURL string, headers http.Header, body []byte) (*api.CNSIRequest, error)
	GetUserTokenInfo(token string) (*api.JWTUserTokenInfo, error)
	GetHttpClient(skipSSLValidation bool, caCert string) http.Client
}

// getUserGUID extracts the logged-in user GUID from the session.
func (c *CloudFoundrySpecification) getUserGUID(ctx *echo.Context) (string, error) {
	return c.nativeProxy().GetSessionStringValue(ctx, "user_id")
}

// getCFUserGUIDForEndpoint resolves the CF UAA user GUID from the OAuth
// token Jetstream stored for the given CF endpoint. getUserGUID() returns
// the Stratos session user; this returns the user_id claim from the CF
// token — the value /v3/roles?user_guids= filters expect.
func (c *CloudFoundrySpecification) getCFUserGUIDForEndpoint(ctx *echo.Context, cnsiGUID string) (string, error) {
	sessionUser, err := c.getUserGUID(ctx)
	if err != nil {
		return "", echo.NewHTTPError(http.StatusUnauthorized, "could not determine session user")
	}
	tok, ok := c.nativeProxy().GetCNSITokenRecord(cnsiGUID, sessionUser)
	if !ok {
		return "", echo.NewHTTPError(http.StatusForbidden, "no token for endpoint")
	}
	info, err := c.nativeProxy().GetUserTokenInfo(tok.AuthToken)
	if err != nil {
		return "", echo.NewHTTPError(http.StatusBadGateway, "could not parse cf token: "+err.Error())
	}
	return info.UserGUID, nil
}

// nativeProxy returns the portal proxy cast to nativeCFProxy.
// Allows tests to replace it by setting c.testProxy.
func (c *CloudFoundrySpecification) nativeProxy() nativeCFProxy {
	if c.testProxy != nil {
		return c.testProxy
	}
	return c.portalProxy
}

// newCapiClient creates a capi client authenticated with Jetstream's stored token.
// Uses an explicit AccessToken so no UAA discovery occurs — the token is passed directly.
//
// Proactively refreshes the stored token if it has expired before handing it
// to capi. Without this check, cfclient sends a dead token and CF returns
// CF-InvalidAuthToken (502 to the caller) — the legacy proxy path
// (oauth_requests.go OAuthHandlerFunc) handles this via both proactive expiry
// and reactive 401, but native handlers bypass that wrapper entirely.
// NewCapiClient is newCapiClient for other plugins: a capi client with the
// user's token for a CF endpoint.
func NewCapiClient(ctx context.Context, proxy api.PortalProxy, cnsiGUID, userGUID string) (capi.Client, error) {
	return newCapiClient(ctx, proxy, cnsiGUID, userGUID)
}

func newCapiClient(ctx context.Context, proxy nativeCFProxy, cnsiGUID, userGUID string) (capi.Client, error) {
	cnsiRecord, err := proxy.GetCNSIRecord(cnsiGUID)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadGateway, "endpoint not found")
	}
	tokenRecord, ok := proxy.GetCNSITokenRecord(cnsiGUID, userGUID)
	if !ok {
		return nil, echo.NewHTTPError(http.StatusForbidden, "no token for endpoint")
	}
	if tokenRecord.TokenExpiry > 0 && time.Unix(tokenRecord.TokenExpiry, 0).Before(time.Now()) {
		slog.Info("[diag refresh] newCapiClient proactive refresh",
			"cnsi", cnsiGUID, "user", userGUID, "expiry", tokenRecord.TokenExpiry,
			"age", time.Since(time.Unix(tokenRecord.TokenExpiry, 0)))
		refreshed, refreshErr := proxy.RefreshOAuthToken(
			cnsiRecord.SkipSSLValidation,
			cnsiGUID, userGUID,
			cnsiRecord.ClientId, cnsiRecord.ClientSecret, cnsiRecord.TokenEndpoint,
		)
		if refreshErr != nil {
			slog.Warn("[diag refresh] CF token refresh FAILED", "cnsi", cnsiGUID, "user", userGUID, "err", refreshErr)
			// Return the raw refresh error (preserving its api.ErrHTTPRequest
			// type) so the classifyNativeErrors middleware can distinguish an
			// unreachable endpoint (5xx/timeout) from a rejected token (401).
			return nil, fmt.Errorf("token refresh failed: %w", refreshErr)
		}
		slog.Info("[diag refresh] OK", "cnsi", cnsiGUID, "user", userGUID, "new_expiry", refreshed.TokenExpiry)
		tokenRecord = refreshed
	}
	// The endpoint's CA has to travel with the client. Without it a
	// foundation using a private CA — a lab, or CF on Kubernetes — fails
	// every native read with "x509: certificate signed by unknown authority"
	// while the endpoint still shows as connected, so the console reports it
	// unreachable and points at the network rather than at trust.
	//
	// SkipSSLValidation is deliberately NOT forwarded. capi gates
	// SkipTLSVerify behind CAPI_DEV_MODE and treats CACertPEM as the
	// supported route for a real foundation, so registering the endpoint
	// with its CA is what makes these reads work. Setting skip-ssl alone
	// leaves this path failing on purpose rather than silently disabling
	// verification for every native call.
	client, err := cfclient.New(ctx, &capi.Config{
		APIEndpoint: cnsiRecord.APIEndpoint.String(),
		AccessToken: tokenRecord.AuthToken,
		CACertPEM:   cnsiRecord.CACert,
	})
	if err != nil {
		// Raw error so the middleware can classify (e.g. an unreachable API
		// endpoint surfaces as a transport/net error → unreachable).
		return nil, fmt.Errorf("cf client init failed: %w", err)
	}
	return client, nil
}

// callWithCapiRetry builds an authenticated capi client and runs op against it.
// If op fails with a 401, it rebuilds the client once and replays op a single
// time. This is the reactive companion to newCapiClient's proactive expiry
// refresh: a token that is still valid when the client is built can be rejected
// by CF anyway — the per-CF token has a ~20-minute life and a poll that fires in
// the last moments before expiry travels to CF (≈700ms RTT) and is 401'd by the
// time CF validates it. By retry time the stored token has genuinely expired, so
// the rebuild's newCapiClient proactively refreshes it and the replay succeeds.
// Without this, a long-lived read poll (app-stats, summary, env) 401s every
// token cycle. Mirrors the inline pattern in native_audit_events_reads.go;
// generic so any native read/write handler can wrap its CAPI call(s).
func callWithCapiRetry[T any](
	reqCtx context.Context,
	proxy nativeCFProxy,
	cnsiGUID, userGUID string,
	op func(capi.Client) (T, error),
) (T, error) {
	var zero T
	client, err := newCapiClient(reqCtx, proxy, cnsiGUID, userGUID)
	if err != nil {
		return zero, err
	}
	res, opErr := op(client)
	if opErr != nil && statusFromCapiError(opErr) == http.StatusUnauthorized {
		if rc, rerr := newCapiClient(reqCtx, proxy, cnsiGUID, userGUID); rerr == nil {
			res, opErr = op(rc)
		}
	}
	return res, opErr
}

// routerFlapRetries and routerFlapBackoff bound the retry loop in
// listWithRouterFlapRetry. 2 retries at 500ms/1s covers the observed
// transient window without holding a user-facing request much past a second.
const routerFlapRetries = 2
const routerFlapBackoff = 500 * time.Millisecond

// listWithRouterFlapRetry runs a CAPI list read, retrying when the failure is
// the gorouter route-flap 404 ("Requested route ... does not exist" — the
// platform router transiently lost the CF API route, so the request never
// reached CAPI). retryablehttp inside capi won't retry it: it's a clean 404
// response, and 404 is a don't-retry status. Reads are idempotent so a short
// retry here is safe; writes must NOT use this wrapper.
func listWithRouterFlapRetry[T any](ctx context.Context, op string, fn func() (T, error)) (T, error) {
	var res T
	var err error
	wait := routerFlapBackoff
	for attempt := 0; ; attempt++ {
		res, err = fn()
		if err == nil || attempt >= routerFlapRetries || !isRouterRouteMissing(err) || ctx.Err() != nil {
			return res, err
		}
		slog.Warn("[diag drain] router-flap retry", "op", op, "attempt", attempt+1, "wait", wait, "err", err)
		select {
		case <-ctx.Done():
			return res, err
		case <-time.After(wait):
		}
		wait *= 2
	}
}

// normaliseStringMap ensures nil maps are returned as empty maps (not null in JSON).
// normaliseStringMap flattens a CF metadata map (map[string]*string since
// fw-capi 3.229.1, where nil means "delete this key" on PATCH) into the plain
// map the frontend consumes. A nil value reads as an empty string.
func normaliseStringMap(m map[string]*string) map[string]string {
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = capi.StringValue(v)
	}
	return out
}

// metaLabels/metaAnnotations safely extract labels/annotations from a *capi.Metadata (may be nil).
func metaLabels(m *capi.Metadata) map[string]string {
	if m == nil {
		return map[string]string{}
	}
	return normaliseStringMap(m.Labels)
}

// appLabels is metaLabels for app rows: nil when the app has no labels, so
// the field is left out of each row of the apps list instead of an empty
// map per app.
func appLabels(m *capi.Metadata) map[string]string {
	if m == nil || len(m.Labels) == 0 {
		return nil
	}
	return normaliseStringMap(m.Labels)
}

func metaAnnotations(m *capi.Metadata) map[string]string {
	if m == nil {
		return map[string]string{}
	}
	return normaliseStringMap(m.Annotations)
}

// relationshipGUID safely extracts a GUID from a capi.Relationship whose Data pointer may be nil.
func relationshipGUID(rel capi.Relationship) string {
	if rel.Data == nil {
		return ""
	}
	return rel.Data.GUID
}

// keyByGUID folds a slice of resources into a guid-keyed map, dropping
// entries whose key resolves empty.
func keyByGUID[T any](items []T, guid func(T) string) map[string]T {
	out := make(map[string]T, len(items))
	for _, item := range items {
		if g := guid(item); g != "" {
			out[g] = item
		}
	}
	return out
}

// ---- handlers ----

const (
	// defaultPerPage is the page size used when draining every page of a CF
	// list endpoint. 500 so each request completes well under the 30s CAPI
	// client timeout (adepttech /v3/spaces at per_page=5000 clocked
	// ~27s/request). Override via env var STRATOS_CF_PER_PAGE for
	// environments with different CAPI performance characteristics.
	defaultPerPage = 500

	// defaultMaxParallelPages bounds the concurrency of the page-2..N fetch
	// after the first page returns TotalPages. Override via env var
	// STRATOS_CF_MAX_PARALLEL_PAGES if the CAPI tolerates more/fewer
	// concurrent requests.
	defaultMaxParallelPages = 5

	// defaultMaxDrainPages bounds how many pages a drain helper will fetch
	// for one list, whatever page count the endpoint reports. At the default
	// page size this is a million rows. Override via env var
	// STRATOS_CF_MAX_PAGES.
	defaultMaxDrainPages = 2000

	// maxPreallocRows caps the capacity reserved up front from the
	// endpoint's reported row count; the slice still grows past it as needed.
	maxPreallocRows = 50000
)

// These hold the defaults until resolvePagingConfig runs. They are not
// initialised from the environment here: a package-level initialiser runs
// before main installs the slog handler, so the two lines reporting the
// resolved values were written by slog's default logger and came out in the
// standard log package's format — plain text even under LOG_TO_JSON, which
// gives a log collector two unparseable records on every boot.
var (
	fullPagePerRequest = defaultPerPage
	maxParallelPages   = defaultMaxParallelPages
	maxDrainPages      = defaultMaxDrainPages
)

// resolvePagingConfig reads the paging overrides from the environment. It is
// called from the plugin's Init, which runs after the log handler is
// installed, so the values it reports are formatted like every other record.
func resolvePagingConfig() {
	fullPagePerRequest = envIntWithDefault("STRATOS_CF_PER_PAGE", defaultPerPage)
	maxParallelPages = envIntWithDefault("STRATOS_CF_MAX_PARALLEL_PAGES", defaultMaxParallelPages)
	maxDrainPages = envIntWithDefault("STRATOS_CF_MAX_PAGES", defaultMaxDrainPages)
}

// checkPaging validates the totals an endpoint reports for a list before a
// drain helper sizes slices and starts workers from them. It returns a
// capacity hint for the result and an error when the page count is more than
// maxDrainPages. A negative or missing count is treated as zero.
func checkPaging(totalResults, totalPages int) (int, error) {
	if totalPages > maxDrainPages {
		return 0, fmt.Errorf("the endpoint reports %d pages, more than the limit of %d (STRATOS_CF_MAX_PAGES)", totalPages, maxDrainPages)
	}
	return capHint(totalResults), nil
}

// capHint turns a reported row count into a safe slice capacity.
func capHint(n int) int {
	return max(0, min(n, maxPreallocRows))
}

// logCapiTiming emits a structured log line for one CAPI list call. Used at
// every cfClient.X.List() call site in the drain helpers so a future 504
// can be attributed to a specific page or filter shape (vs guessed at).
//
// Format is greppable key=value: `[trace capi] op=<name> page=<n>
// per_page=<n> filter_orgs=<n> duration=<ms>ms err=<...> rows=<n> total=<n>`.
//
// Pass filterOrgs=-1 when the filter doesn't apply to the call. Pass
// rows/total=-1 when the call errored and no response is available.
func logCapiTiming(op string, page, perPage, filterOrgs int, start time.Time, err error, rows, total int) {
	dur := time.Since(start)
	attrs := []any{"op", op, "page", page, "per_page", perPage, "duration", dur.String()}
	if filterOrgs >= 0 {
		attrs = append(attrs, "filter_orgs", filterOrgs)
	}
	if rows >= 0 {
		attrs = append(attrs, "rows", rows)
	}
	if total >= 0 {
		attrs = append(attrs, "total", total)
	}
	if err != nil {
		slog.Warn("[trace capi]", append(attrs, "err", err.Error())...)
		return
	}
	slog.Info("[trace capi]", attrs...)
}

// logHandlerTiming emits a structured log line for one handler invocation.
// Use it via `defer logHandlerTiming("getNativeX", time.Now(), &err, &rows)`
// at the top of a handler — the deferred call captures total wall-time and
// completion status. If the handler is cut off mid-flight (e.g., gorouter
// timeout) this line will not appear, which itself is the diagnostic signal.
func logHandlerTiming(op, cnsiGUID string, start time.Time, errPtr *error, rowsPtr *int) {
	dur := time.Since(start)
	attrs := []any{"op", op, "cnsi", cnsiGUID, "total_duration", dur.String()}
	if rowsPtr != nil {
		attrs = append(attrs, "rows", *rowsPtr)
	}
	if errPtr != nil && *errPtr != nil {
		slog.Warn("[trace handler]", append(attrs, "err", (*errPtr).Error())...)
		return
	}
	slog.Info("[trace handler]", attrs...)
}

// envIntWithDefault reads a positive integer from the named env var, falling
// back to the supplied default on unset, non-numeric, or non-positive values.
// Logs the resolved value at info level so operators can confirm what's in
// effect after cf set-env + restage.
func envIntWithDefault(name string, def int) int {
	raw := os.Getenv(name)
	if raw == "" {
		slog.Info("env var unset, using the default", "var", name, "default", def)
		return def
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		slog.Warn("env var is not a positive integer, using the default", "var", name, "value", raw, "default", def)
		return def
	}
	slog.Info("env var overrides the default", "var", name, "value", n, "default", def)
	return n
}

// envIntWithDefaultQuiet is envIntWithDefault without the log line, for values
// read on each request.
func envIntWithDefaultQuiet(name string, def int) int {
	if n, err := strconv.Atoi(os.Getenv(name)); err == nil && n > 0 {
		return n
	}
	return def
}

// (drain helpers listAllOrgs / listAllApps / listAllSpaces removed in the
// paging-only sweep — the top-level list handlers forward the caller's
// per_page directly to a single CAPI page. listAllRoutes is retained because the
// non-counts branch of getNativeRouteCount still needs the full route set
// to populate destinations.)

// cnsiGUID is required: stamped on every St* so the response is self-
// describing once items from multiple CFs are merged on the frontend.
func toStOrg(r capi.Organization, cnsiGUID string) StOrg {
	quotaGUID := ""
	if r.Relationships != nil {
		quotaGUID = relationshipGUID(r.Relationships.Quota)
	}
	return StOrg{
		GUID:        r.GUID,
		CnsiGUID:    cnsiGUID,
		Name:        r.Name,
		Status:      "active",
		QuotaGUID:   quotaGUID,
		Labels:      metaLabels(r.Metadata),
		Annotations: metaAnnotations(r.Metadata),
		CreatedAt:   r.CreatedAt.Format(time.RFC3339),
		UpdatedAt:   r.UpdatedAt.Format(time.RFC3339),
	}
}

// cnsiGUID is required (see toStOrg).
func toStApp(r capi.App, cnsiGUID string) StApp {
	// V3's lifecycle.data is a free-form map; for buildpack lifecycle
	// (the common case) it carries `stack` as a string. Other lifecycles
	// (docker) leave it absent — StackName stays empty and is omitted
	// from the wire payload via the omitempty tag.
	stackName, _ := r.Lifecycle.Data["stack"].(string)
	return StApp{
		GUID:      r.GUID,
		CnsiGUID:  cnsiGUID,
		Name:      r.Name,
		State:     r.State,
		Labels:    appLabels(r.Metadata),
		SpaceGUID: relationshipGUID(r.Relationships.Space),
		StackName: stackName,
		Routes:    []StAppRoute{},
		CreatedAt: r.CreatedAt.Format(time.RFC3339),
		UpdatedAt: r.UpdatedAt.Format(time.RFC3339),
	}
}

// cnsiGUID is required (see toStOrg).
func toStSpace(r capi.Space, cnsiGUID string) StSpace {
	quotaGUID := ""
	if r.Relationships.Quota != nil {
		quotaGUID = relationshipGUID(*r.Relationships.Quota)
	}
	return StSpace{
		GUID:      r.GUID,
		CnsiGUID:  cnsiGUID,
		Name:      r.Name,
		OrgGUID:   relationshipGUID(r.Relationships.Organization),
		CreatedAt: r.CreatedAt.Format(time.RFC3339),
		UpdatedAt: r.UpdatedAt.Format(time.RFC3339),
		QuotaGUID: quotaGUID,
	}
}

// getNativeOrgs dispatches on ?return=
//   - counts: per_page=1, totalResults only
//   - (default): single CAPI page passthrough, Stratos paged envelope.
//     Caller's per_page/page forward verbatim to /v3/organizations; absent,
//     V3 server defaults apply. ?enrich=none skips the space and app counts.
func (c *CloudFoundrySpecification) getNativeOrgs(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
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
		params := capi.NewQueryParams().WithPerPage(1)
		raw, err := listWithRouterFlapRetry(ctx.Request().Context(), "orgs.counts", func() (*capi.ListResponse[capi.Organization], error) {
			return cfClient.Organizations().List(ctx.Request().Context(), params)
		})
		if err != nil {
			return err
		}
		orgs := make([]StOrg, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			orgs = append(orgs, toStOrg(r, cnsiGUID))
		}
		return ctx.JSON(http.StatusOK, StOrgsResponse{Resources: orgs, TotalResults: raw.Pagination.TotalResults})
	}

	perPage, page, present := parsePerPageAndPage(ctx)
	params := applyPagingParams(capi.NewQueryParams(), perPage, page, present)

	// Optional guid-batch filter: ?guids=g1,g2,... forwards as
	// /v3/organizations?guids=g1,g2 — used by the App Wall visible-row name
	// resolver (slice 2 step 10 #4) to fill in org names for guids that
	// fell outside the bounded catalog page. Bounded by visible row count
	// (~25-100), so it can't time out the way an unbounded drain would.
	if rawGuids := ctx.QueryParam("guids"); rawGuids != "" {
		guids := splitNonEmpty(rawGuids, ",")
		if len(guids) > 0 {
			params = params.WithFilter("guids", guids...)
		}
	}

	raw, lerr := listWithRouterFlapRetry(ctx.Request().Context(), "orgs.page", func() (*capi.ListResponse[capi.Organization], error) {
		return cfClient.Organizations().List(ctx.Request().Context(), params)
	})
	if lerr != nil {
		return lerr
	}

	// ?enrich=none leaves out the space and app counts. Most pages need the
	// names only, and counting reads every app of the orgs first: minutes on
	// a foundation with thousands of apps.
	if ctx.QueryParam("enrich") == "none" {
		orgs := make([]StOrg, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			orgs = append(orgs, toStOrg(r, cnsiGUID))
		}
		return ctx.JSON(http.StatusOK, StratosPagedResponse[StOrg]{
			Resources:  orgs,
			Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
		})
	}

	// Enrich with per-org space + app counts via concurrent CAPI drains
	// (errgroup). The apps-to-org attribution needs the space→org map
	// but the HTTP drain itself doesn't, so we split the drain from the
	// attribution and fan them out in parallel. fetchSpacesForOrgs and
	// drainAppsForOrgs both take context.Context (not *echo.Context) so
	// they're safe to call from goroutines; fw-capi's underlying
	// retryablehttp.Client is concurrent-safe. Each goroutine writes to
	// disjoint output vars and eg.Wait() establishes happens-before for
	// the main goroutine's reads.
	//
	// An earlier A/B against adepttech showed parallel at neutral-to-
	// slightly-worse p50 vs sequential — most likely because the
	// upstream CAPI is the bottleneck and two concurrent drains
	// contend on its connection pool. Kept parallel anyway because:
	// (1) it eliminates a latent goroutine-safety landmine (*echo.Context
	// is not concurrent-safe), (2) it leaves the door open for future
	// fw-capi / CAPI improvements that benefit from parallelism, and
	// (3) the real perf win lives in the frontend cache short-circuit
	// (loadDetails()), which skips this call entirely on warm cache.
	orgGUIDs := make([]string, 0, len(raw.Resources))
	for _, r := range raw.Resources {
		if r.GUID != "" {
			orgGUIDs = append(orgGUIDs, r.GUID)
		}
	}
	var (
		spaceCounts map[string]int
		spaceToOrg  map[string]string
		rawApps     []capi.App
	)
	eg, egCtx := errgroup.WithContext(ctx.Request().Context())
	eg.Go(func() error {
		sc, sm, err := fetchSpacesForOrgs(egCtx, cfClient, orgGUIDs)
		spaceCounts, spaceToOrg = sc, sm
		if err != nil {
			slog.Warn("[diag drain]", "op", "orgs.relations.spaces", "fail_kind", diagFailKind(ctx.Request().Context(), err), "err", err)
		}
		return err
	})
	eg.Go(func() error {
		a, err := drainAppsForOrgs(egCtx, cfClient, orgGUIDs)
		rawApps = a
		if err != nil {
			slog.Warn("[diag drain]", "op", "orgs.relations.apps", "fail_kind", diagFailKind(ctx.Request().Context(), err), "err", err)
		}
		return err
	})
	_ = eg.Wait() // lazy-non-fatal: partial counts beat blocking the row payload
	appCounts := attributeAppsToOrgs(rawApps, spaceToOrg)

	orgs := make([]StOrg, 0, len(raw.Resources))
	for _, r := range raw.Resources {
		o := toStOrg(r, cnsiGUID)
		spaces, apps := spaceCounts[r.GUID], appCounts[r.GUID]
		o.SpacesCount, o.AppsCount = &spaces, &apps
		orgs = append(orgs, o)
	}
	return ctx.JSON(http.StatusOK, StratosPagedResponse[StOrg]{
		Resources:  orgs,
		Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
	})
}

// getNativeApps dispatches on ?return=
//   - counts: per_page=1, totalResults only
//   - recent: per_page=10, order_by=-updated_at (top 10 most recently pushed)
//   - summary: Stratos-shape paged response with paging/sort/filter params
//     (WU 3 — see native_apps_summary.go for handler)
//   - (default): single CAPI page passthrough, Stratos paged envelope.
//
// Optional filters (default path only):
//   - ?guids=g1,g2,...  name-resolution lookup by app guid (Routes tab
//     Apps-Attached column resolver). Triggers the enrichment-skip path
//     (no per-app process / space / route fan-out) and returns the flat
//     StAppsResponse envelope since the caller only needs guid → name.
//   - ?names=n1,n2,...  exact names; composes with ?space_guids.
func (c *CloudFoundrySpecification) getNativeApps(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	userGUID, err := c.getUserGUID(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "could not determine user")
	}

	cfClient, err := newCapiClient(ctx.Request().Context(), c.nativeProxy(), cnsiGUID, userGUID)
	if err != nil {
		return err
	}

	ctx.Response().Header().Set("X-Stratos-Schema-Version", stratosSchemaVersion)

	switch ctx.QueryParam("return") {
	case "counts":
		// Optional per-org or per-space scoping for the counts branch — used
		// by CloudFoundryEndpointService.fetchAppCount when A.#1 retired the
		// V2 ngrx-pagination count helper. Mirrors the filter names CF v3 uses
		// on /v3/apps and the same comma-split convention as the list-path
		// space_guids filter below.
		//
		// The guid scoping is chunked (an org's full space list can exceed
		// the platform's URI ceiling — #5579); counts sum across chunks
		// since the guid sets are disjoint. Consumers read only
		// totalResults, so Resources stays empty.
		orgScope := splitNonEmpty(ctx.QueryParam("organization_guids"), ",")
		spaceScope := splitNonEmpty(ctx.QueryParam("space_guids"), ",")
		// names is an exact-match filter on /v3/apps — the app-name-unique
		// validator asks "count of apps with this name in this space" and
		// reads totalResults > 0.
		nameScope := splitNonEmpty(ctx.QueryParam("names"), ",")
		total := 0
		runCount := func(orgChunk, spaceChunk []string) error {
			params := capi.NewQueryParams().WithPerPage(1)
			if len(orgChunk) > 0 {
				params = params.WithFilter("organization_guids", orgChunk...)
			}
			if len(spaceChunk) > 0 {
				params = params.WithFilter("space_guids", spaceChunk...)
			}
			if len(nameScope) > 0 {
				params = params.WithFilter("names", nameScope...)
			}
			raw, err := listWithRouterFlapRetry(ctx.Request().Context(), "apps.counts", func() (*capi.ListResponse[capi.App], error) {
				return cfClient.Apps().List(ctx.Request().Context(), params)
			})
			if err != nil {
				return err
			}
			total += raw.Pagination.TotalResults
			return nil
		}
		var err error
		switch {
		case len(spaceScope) > 0:
			err = forEachGuidChunk("space_guids", spaceScope, func(chunk []string) error { return runCount(orgScope, chunk) })
		case len(orgScope) > 0:
			err = forEachGuidChunk("organization_guids", orgScope, func(chunk []string) error { return runCount(chunk, nil) })
		default:
			err = runCount(nil, nil)
		}
		if err != nil {
			return err
		}
		return ctx.JSON(http.StatusOK, StAppsResponse{Resources: []StApp{}, TotalResults: total})

	case "recent":
		params := capi.NewQueryParams().WithPerPage(10).WithOrderBy("-updated_at")
		raw, err := listWithRouterFlapRetry(ctx.Request().Context(), "apps.recent", func() (*capi.ListResponse[capi.App], error) {
			return cfClient.Apps().List(ctx.Request().Context(), params)
		})
		if err != nil {
			return err
		}
		// A V3 app has no instance count; it is on the web process. Without
		// it every row reads 0 instances, which the home page showed as
		// "Deployed, No Instances". One /v3/processes call covers the page;
		// on failure the rows go out without it, as the default path does.
		appGUIDs := make([]string, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			appGUIDs = append(appGUIDs, r.GUID)
		}
		processes, _ := fetchWebProcessesForApps(ctx, cfClient, appGUIDs)
		apps := make([]StApp, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			s := toStApp(r, cnsiGUID)
			if proc, ok := processes[r.GUID]; ok {
				mem := proc.MemoryInMB
				disk := proc.DiskInMB
				s.Memory = &mem
				s.DiskQuota = &disk
				s.Instances = proc.Instances
			}
			apps = append(apps, s)
		}
		return ctx.JSON(http.StatusOK, StAppsResponse{Resources: apps, TotalResults: raw.Pagination.TotalResults})

	case "summary":
		return c.getNativeAppsSummary(ctx, cfClient)
	}

	perPage, page, present := parsePerPageAndPage(ctx)
	params := applyPagingParams(capi.NewQueryParams(), perPage, page, present)

	// Optional guid-batch filter: ?guids=g1,g2,... forwards as
	// /v3/apps?guids=g1,g2 — used by the slice-3 Routes tab Apps-Attached
	// column resolver to fill in app names for the destinations of visible
	// route rows. Bounded by visible row count so it can't time out the
	// way an unbounded drain would. When present we skip the per-app
	// process / space / route enrichment: the resolver only needs guid →
	// name mapping, and the three extra fan-out calls are unjustifiable
	// for a name lookup.
	guidsFilter := false
	if rawGuids := ctx.QueryParam("guids"); rawGuids != "" {
		guids := splitNonEmpty(rawGuids, ",")
		if len(guids) > 0 {
			params = params.WithFilter("guids", guids...)
			guidsFilter = true
		}
	}

	// Optional space scoping: ?space_guids=g1,g2,... forwards as
	// /v3/apps?space_guids=g1,g2 — used by the bind-app dropdown in the
	// service-instance create wizard (and any other consumer that wants
	// just the apps in a known space). Composes with the guidsFilter
	// branch above; the enrichment-skip is only triggered by guids=,
	// since space_guids= still wants the space-name + memory rows.
	if rawSpaces := ctx.QueryParam("space_guids"); rawSpaces != "" {
		spaces := splitNonEmpty(rawSpaces, ",")
		if len(spaces) > 0 {
			params = params.WithFilter("space_guids", spaces...)
		}
	}

	// Optional exact-match name filter, as on the counts branch: the end of a
	// deploy looks up the app it just pushed.
	if names := splitNonEmpty(ctx.QueryParam("names"), ","); len(names) > 0 {
		params = params.WithFilter("names", names...)
	}

	raw, lerr := listWithRouterFlapRetry(ctx.Request().Context(), "apps.page", func() (*capi.ListResponse[capi.App], error) {
		return cfClient.Apps().List(ctx.Request().Context(), params)
	})
	if lerr != nil {
		return lerr
	}

	if guidsFilter {
		// Name-resolution lookup path: skip enrichment.
		apps := make([]StApp, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			apps = append(apps, toStApp(r, cnsiGUID))
		}
		return ctx.JSON(http.StatusOK, StAppsResponse{Resources: apps, TotalResults: raw.Pagination.TotalResults})
	}

	// Enrich each app with its web-process memory / diskQuota / instances
	// and its parent space's name. V3 moves the process fields off the app
	// onto the web process, and the space name was always carried via a
	// separate /v3/spaces fetch on the client. Stitching both server-side
	// gives downstream consumers (Memory Usage tile, app-wall Space cell)
	// rich rows from a single payload.
	appGUIDs := make([]string, 0, len(raw.Resources))
	spaceGUIDsSeen := make(map[string]struct{}, len(raw.Resources))
	spaceGUIDs := make([]string, 0)
	for _, r := range raw.Resources {
		appGUIDs = append(appGUIDs, r.GUID)
		spaceGUID := relationshipGUID(r.Relationships.Space)
		if spaceGUID != "" {
			if _, seen := spaceGUIDsSeen[spaceGUID]; !seen {
				spaceGUIDsSeen[spaceGUID] = struct{}{}
				spaceGUIDs = append(spaceGUIDs, spaceGUID)
			}
		}
	}
	processes, _ := fetchWebProcessesForApps(ctx, cfClient, appGUIDs)
	spaces, _ := fetchSpacesByGUIDs(ctx, cfClient, spaceGUIDs)
	// Routes are fetched lazily-non-fatal on the default path — same
	// pattern as processes/spaces. On error, each row's Routes stays as
	// the empty slice toStApp seeded; tristate signalling on this path
	// is intentionally minimal (the summary path carries the full
	// _meta.unavailable / _meta.errors envelope).
	routesByApp, _ := fetchRoutesForApps(ctx, cfClient, appGUIDs)
	// Droplets are fetched lazily-non-fatal too — same posture as routes
	// above. On error, dropletsByApp is nil and every row's lookup below
	// simply misses, leaving LastRefreshedAt at its zero value.
	dropletsByApp, _ := fetchDropletsForApps(ctx, cfClient, appGUIDs)
	// Orgs-by-guid: derives the unique org guids from the spaces we
	// already fetched and stitches OrgName per row. Mirrors the
	// getNativeAppsSummary path so frontend can render the CF/Org/Space
	// cell without a separate orgs-catalog fetch.
	uniqueOrgGUIDs := make(map[string]struct{})
	for _, sp := range spaces {
		if og := relationshipGUID(sp.Relationships.Organization); og != "" {
			uniqueOrgGUIDs[og] = struct{}{}
		}
	}
	orgGUIDs := make([]string, 0, len(uniqueOrgGUIDs))
	for og := range uniqueOrgGUIDs {
		orgGUIDs = append(orgGUIDs, og)
	}
	orgs, _ := fetchOrgsByGUIDs(ctx, cfClient, orgGUIDs)

	apps := make([]StApp, 0, len(raw.Resources))
	for _, r := range raw.Resources {
		s := toStApp(r, cnsiGUID)
		if proc, ok := processes[r.GUID]; ok {
			mem := proc.MemoryInMB
			disk := proc.DiskInMB
			s.Memory = &mem
			s.DiskQuota = &disk
			s.Instances = proc.Instances
		}
		if space, ok := spaces[s.SpaceGUID]; ok {
			s.SpaceName = space.Name
			if orgGuid := relationshipGUID(space.Relationships.Organization); orgGuid != "" {
				s.OrgGUID = &orgGuid
				if o, ok := orgs[orgGuid]; ok {
					s.OrgName = o.Name
				}
			}
		}
		if rts, ok := routesByApp[r.GUID]; ok {
			s.Routes = rts
		}
		if ts, ok := dropletsByApp[r.GUID]; ok {
			s.LastRefreshedAt = ts
		}
		apps = append(apps, s)
	}
	return ctx.JSON(http.StatusOK, StratosPagedResponse[StApp]{
		Resources:  apps,
		Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
	})
}

// getNativeSpaces dispatches on ?return=
//   - counts: per_page=1, totalResults only (fast path — no list drain)
//   - (default): single CAPI page passthrough, Stratos paged envelope.
//     Caller's per_page/page forward verbatim to /v3/spaces; absent, V3
//     server defaults apply.
//
// Optional filters:
//   - ?guids=g1,g2,...               name-resolution lookup by space guid
//   - ?organization_guids=g1,g2,...  name-resolution drain scoped to N orgs
//
// Either filter triggers the enrichment-skip path (no per-space app/route
// counts) since the App Wall name resolver only needs name → guid mapping.
func (c *CloudFoundrySpecification) getNativeSpaces(ctx *echo.Context) (err error) {
	cnsiGUID := ctx.Param("cnsiGuid")
	rows := 0
	start := time.Now()
	defer logHandlerTiming("getNativeSpaces", cnsiGUID, start, &err, &rows)

	userGUID, uerr := c.getUserGUID(ctx)
	if uerr != nil {
		err = echo.NewHTTPError(http.StatusUnauthorized, "could not determine user")
		return err
	}

	cfClient, cerr := newCapiClient(ctx.Request().Context(), c.nativeProxy(), cnsiGUID, userGUID)
	if cerr != nil {
		err = cerr
		return err
	}

	ctx.Response().Header().Set("X-Stratos-Schema-Version", stratosSchemaVersion)

	if ctx.QueryParam("return") == "counts" {
		params := capi.NewQueryParams().WithPerPage(1)
		cStart := time.Now()
		raw, lerr := listWithRouterFlapRetry(ctx.Request().Context(), "spaces.counts", func() (*capi.ListResponse[capi.Space], error) {
			return cfClient.Spaces().List(ctx.Request().Context(), params)
		})
		cRows, cTotal := -1, -1
		if raw != nil {
			cRows = len(raw.Resources)
			cTotal = raw.Pagination.TotalResults
		}
		logCapiTiming("getNativeSpaces.counts", 1, 1, -1, cStart, lerr, cRows, cTotal)
		if lerr != nil {
			err = lerr
			return err
		}
		spaces := make([]StSpace, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			spaces = append(spaces, toStSpace(r, cnsiGUID))
		}
		rows = len(spaces)
		return ctx.JSON(http.StatusOK, StSpacesResponse{Resources: spaces, TotalResults: raw.Pagination.TotalResults})
	}

	perPage, page, present := parsePerPageAndPage(ctx)
	params := applyPagingParams(capi.NewQueryParams(), perPage, page, present)

	// Optional guid-batch filter: ?guids=g1,g2,... forwards as
	// /v3/spaces?guids=g1,g2 — used by the App Wall visible-row name
	// resolver (slice 2 step 10 #4) to fill in space names for guids that
	// fell outside the bounded catalog page. Bounded by visible row count
	// (~25-100), so it can't time out the way an unbounded drain would.
	// When present we skip the per-space app/route count enrichment: the
	// resolver only needs name → guid mapping, and skipping the two extra
	// filtered /v3/apps + /v3/routes calls keeps the lookup cheap.
	//
	// Optional org-batch filter: ?organization_guids=g1,g2,... forwards as
	// /v3/spaces?organization_guids=g1,g2 — used by the App Wall name
	// resolver to drain spaces in priority-ordered org chunks instead of
	// one unbounded /v3/spaces page. Bounds each request to "spaces of N
	// orgs" so a CF with thousands of spaces never trips gorouter's 30 s
	// ceiling. Same enrichment-skip rationale as the guids filter: the
	// caller only needs name → guid mapping.
	guidsFilter := ""
	if rawGuids := ctx.QueryParam("guids"); rawGuids != "" {
		guids := splitNonEmpty(rawGuids, ",")
		if len(guids) > 0 {
			params = params.WithFilter("guids", guids...)
			guidsFilter = rawGuids
		}
	}
	if rawOrgGuids := ctx.QueryParam("organization_guids"); rawOrgGuids != "" {
		orgGuids := splitNonEmpty(rawOrgGuids, ",")
		if len(orgGuids) > 0 {
			params = params.WithFilter("organization_guids", orgGuids...)
			guidsFilter = rawOrgGuids
		}
	}

	pStart := time.Now()
	raw, lerr := listWithRouterFlapRetry(ctx.Request().Context(), "spaces.page", func() (*capi.ListResponse[capi.Space], error) {
		return cfClient.Spaces().List(ctx.Request().Context(), params)
	})
	pRows, pTotal := -1, -1
	if raw != nil {
		pRows = len(raw.Resources)
		pTotal = raw.Pagination.TotalResults
	}
	logCapiTiming("getNativeSpaces.page", page, perPage, 0, pStart, lerr, pRows, pTotal)
	if lerr != nil {
		err = lerr
		return err
	}

	// ?enrich=none skips the per-space app/route count enrichment. The
	// EndpointDataService prewarm drains the full space list purely as a
	// guid→name catalog (routes/users/audit-events resolvers read only
	// name+guid); the per-space counts it would compute here are never
	// displayed off this list — the org→spaces tab sources counts from
	// getNativeOrgSpaces instead. Skipping the enrichment turns each page
	// from ~8 sequential filtered CAPI round-trips into one, which is the
	// dominant cost on large foundations.
	skipEnrich := ctx.QueryParam("enrich") == "none"

	spaces := make([]StSpace, 0, len(raw.Resources))
	if guidsFilter != "" || skipEnrich {
		// Name-resolution / no-enrich path: skip enrichment.
		for _, r := range raw.Resources {
			spaces = append(spaces, toStSpace(r, cnsiGUID))
		}
	} else {
		// Enrich each space with per-space app + route counts via two filtered
		// /v3/apps and /v3/routes calls (one each, batched on space_guids).
		// Lazy-non-fatal: enrichment failures degrade silently to count=0 —
		// same default-path policy as getNativeApps' process / space joins.
		spaceGUIDs := make([]string, 0, len(raw.Resources))
		for _, r := range raw.Resources {
			if r.GUID != "" {
				spaceGUIDs = append(spaceGUIDs, r.GUID)
			}
		}
		appCounts, _ := fetchAppCountsForSpaces(ctx, cfClient, spaceGUIDs)
		routeCounts, _ := fetchRouteCountsForSpaces(ctx, cfClient, spaceGUIDs)
		for _, r := range raw.Resources {
			s := toStSpace(r, cnsiGUID)
			s.AppCount = appCounts[r.GUID]
			s.RouteCount = routeCounts[r.GUID]
			spaces = append(spaces, s)
		}
	}
	rows = len(spaces)

	return ctx.JSON(http.StatusOK, StratosPagedResponse[StSpace]{
		Resources:  spaces,
		Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
	})
}

// listAllRoutes drains /v3/routes and returns the full set plus the total
// count. Page 1 synchronous; pages 2..N parallel with bounded concurrency.
// Mirrors listAllOrgs/listAllSpaces/listAllApps.
//
// spaceGUIDs (optional) narrows the drain to routes within the given space
// guids via CF v3's space_guids filter. Empty string = unfiltered (legacy
// behavior — drain every route on the cnsi). The slice 3.5 map-routes picker
// passes the app's space guid here so production tenants with thousands of
// routes don't get drained client-side.
func listAllRoutes(ctx context.Context, cfClient capi.Client, spaceGUIDs string) ([]capi.Route, int, error) {
	withRouteFilters := func(p *capi.QueryParams) *capi.QueryParams {
		if spaceGUIDs != "" {
			guids := splitNonEmpty(spaceGUIDs, ",")
			if len(guids) > 0 {
				p = p.WithFilter("space_guids", guids...)
			}
		}
		return p
	}

	firstParams := withRouteFilters(capi.NewQueryParams().WithPerPage(fullPagePerRequest))
	firstParams.Page = 1
	first, err := listWithRouterFlapRetry(ctx, "routes.page1", func() (*capi.ListResponse[capi.Route], error) {
		return listRoutesWithDomain(ctx, cfClient, firstParams)
	})
	if err != nil {
		return nil, 0, err
	}
	totalResults := first.Pagination.TotalResults
	totalPages := first.Pagination.TotalPages
	hint, err := checkPaging(totalResults, totalPages)
	if err != nil {
		return nil, 0, err
	}
	all := make([]capi.Route, 0, hint)
	all = append(all, first.Resources...)
	if totalPages <= 1 {
		return all, totalResults, nil
	}

	pageResources := make([][]capi.Route, totalPages+1)
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(maxParallelPages)
	for page := 2; page <= totalPages; page++ {
		p := page
		g.Go(func() error {
			params := withRouteFilters(capi.NewQueryParams().WithPerPage(fullPagePerRequest))
			params.Page = p
			raw, err := listWithRouterFlapRetry(gctx, "routes.pageN", func() (*capi.ListResponse[capi.Route], error) {
				return listRoutesWithDomain(gctx, cfClient, params)
			})
			if err != nil {
				slog.Warn("[diag drain]", "op", "routes.pageN", "page", p, "fail_kind", diagFailKind(ctx, err), "err", err)
				return err
			}
			pageResources[p] = raw.Resources
			return nil
		})
	}
	if err := g.Wait(); err != nil {
		return nil, 0, err
	}
	for p := 2; p <= totalPages; p++ {
		all = append(all, pageResources[p]...)
	}
	return all, totalResults, nil
}

// getNativeRouteCount dispatches on ?return=
//   - counts (default legacy path): per_page=1, totalResults only. Kept as
//     the default because home-page card count + endpoint-data route count
//     only need the total. Counts is a deliberate fast path: 1 CAPI call,
//     no destinations fan-out, no marshaling of resources. The data branch
//     drains every page (per_page=fullPagePerRequest, parallel pages 2..N)
//     and would be much slower for the count-only consumers.
//   - (none or any other value): full list, paginated, with each route's
//     mapped apps read from the inline destinations field on /v3/routes.
//     Used by the CloudFoundrySpaceRoutesSignalComponent and slice 3.5's
//     map-routes picker.
//
// The query-param dispatch mirrors getNativeOrgs/getNativeApps/getNativeSpaces.
// "counts" retains the original wire format on the same URL so endpoint-data
// consumers don't need to change URLs.
func (c *CloudFoundrySpecification) getNativeRouteCount(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	// space_guids forwards CF v3's /v3/routes?space_guids= filter to narrow
	// the drain. Used by slice 3.5's map-routes picker so production tenants
	// with thousands of routes across hundreds of spaces don't pay a full
	// drain when the user only wants routes within one space. Empty = legacy
	// unfiltered drain (full CF Routes list page).
	//
	// Honored on the full-list branch and (since A.#1) on the counts branch
	// too — the per-org Routes summary card needs an organization-scoped
	// route count without paying for a full route drain.
	spaceGUIDs := ctx.QueryParam("space_guids")
	orgGUIDs := ctx.QueryParam("organization_guids")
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
		// Request per_page=1 — we only need the total count, not all resources.
		params := capi.NewQueryParams().WithPerPage(1)
		if orgGUIDs != "" {
			orgs := splitNonEmpty(orgGUIDs, ",")
			if len(orgs) > 0 {
				params = params.WithFilter("organization_guids", orgs...)
			}
		}
		if spaceGUIDs != "" {
			spaces := splitNonEmpty(spaceGUIDs, ",")
			if len(spaces) > 0 {
				params = params.WithFilter("space_guids", spaces...)
			}
		}
		raw, err := listWithRouterFlapRetry(ctx.Request().Context(), "routes.counts", func() (*capi.ListResponse[capi.Route], error) {
			return cfClient.Routes().List(ctx.Request().Context(), params)
		})
		if err != nil {
			return err
		}
		return ctx.JSON(http.StatusOK, StRoutesResponse{
			TotalResults: raw.Pagination.TotalResults,
		})
	}

	resources, totalResults, err := listAllRoutes(ctx.Request().Context(), cfClient, spaceGUIDs)
	if err != nil {
		return err
	}
	routes := make([]StRoute, 0, len(resources))
	for _, r := range resources {
		// Destinations are inline on /v3/routes — toStRoute populates
		// AppGUIDs from r.Destinations directly. No fan-out needed.
		routes = append(routes, toStRoute(r, cnsiGUID))
	}
	return ctx.JSON(http.StatusOK, StRoutesResponse{
		Resources:    routes,
		TotalResults: totalResults,
	})
}

func (c *CloudFoundrySpecification) getNativeOrgDetail(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	orgGUID := ctx.Param("orgGuid")
	userGUID, err := c.getUserGUID(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "could not determine user")
	}

	cfClient, err := newCapiClient(ctx.Request().Context(), c.nativeProxy(), cnsiGUID, userGUID)
	if err != nil {
		return err
	}

	r, err := cfClient.Organizations().Get(ctx.Request().Context(), orgGUID)
	if err != nil {
		return echo.NewHTTPError(statusFromCapiError(err), err.Error())
	}

	detail := StOrgDetail{
		StOrg:  toStOrg(*r, cnsiGUID),
		Spaces: []StSpace{},
	}

	ctx.Response().Header().Set("X-Stratos-Schema-Version", stratosSchemaVersion)
	return ctx.JSON(http.StatusOK, detail)
}

// getNativeSpaceDetail handles GET /pp/v1/cf/spaces/{cnsiGuid}/{spaceGuid}.
//
// The space Get, its app and route counts and the V3 space-feature `ssh`
// flag (which V3 moved off the space resource) run concurrently. Only the
// space Get can fail the call: a failed count degrades to 0, and a failed
// feature fetch is logged and returns AllowSSH=false — the SSH/env-var UI
// just falls back to its disabled state.
func (c *CloudFoundrySpecification) getNativeSpaceDetail(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	spaceGUID := ctx.Param("spaceGuid")
	userGUID, err := c.getUserGUID(ctx)
	if err != nil {
		return echo.NewHTTPError(http.StatusUnauthorized, "could not determine user")
	}

	cfClient, err := newCapiClient(ctx.Request().Context(), c.nativeProxy(), cnsiGUID, userGUID)
	if err != nil {
		return err
	}

	// The space, its counts and the ssh feature are independent CC reads:
	// run them together so the page waits for the slowest, not the sum.
	var (
		r                    *capi.Space
		spaceErr             error
		appCount, routeCount int
		feature              *capi.SpaceFeature
		ferr                 error
	)
	g, gctx := errgroup.WithContext(ctx.Request().Context())
	g.Go(func() error { r, spaceErr = cfClient.Spaces().Get(gctx, spaceGUID); return nil })
	g.Go(func() error { appCount, _ = countAppsInSpace(gctx, cfClient, spaceGUID); return nil })
	g.Go(func() error { routeCount, _ = countRoutesInSpace(gctx, cfClient, spaceGUID); return nil })
	g.Go(func() error { feature, ferr = cfClient.Spaces().GetFeature(gctx, spaceGUID, "ssh"); return nil })
	_ = g.Wait()
	if spaceErr != nil {
		return echo.NewHTTPError(statusFromCapiError(spaceErr), spaceErr.Error())
	}

	detail := StSpaceDetail{
		StSpace: toStSpace(*r, cnsiGUID),
	}
	// The space summary's tiles read the counts straight off this payload;
	// V3 spaces carry none inline, so without them every space rendered
	// "0 Apps / 0 Routes" (#5670). Lazy-non-fatal like the list handlers.
	detail.AppCount = appCount
	detail.RouteCount = routeCount

	// Best-effort SSH-feature lookup; failure here is non-fatal.
	if ferr != nil {
		slog.Warn("getNativeSpaceDetail: ssh feature lookup failed", "space", spaceGUID, "err", ferr)
	} else if feature != nil {
		detail.AllowSSH = feature.Enabled
	}

	ctx.Response().Header().Set("X-Stratos-Schema-Version", stratosSchemaVersion)
	return ctx.JSON(http.StatusOK, detail)
}

// countAppsInSpace and countRoutesInSpace read one space's count from the
// total_results of a per_page=1 list: one small response, however many
// apps or routes the space holds.
func countAppsInSpace(ctx context.Context, cfClient capi.Client, spaceGUID string) (int, error) {
	raw, err := cfClient.Apps().List(ctx, capi.NewQueryParams().WithPerPage(1).WithFilter("space_guids", spaceGUID))
	if err != nil {
		return 0, err
	}
	return raw.Pagination.TotalResults, nil
}

func countRoutesInSpace(ctx context.Context, cfClient capi.Client, spaceGUID string) (int, error) {
	raw, err := cfClient.Routes().List(ctx, capi.NewQueryParams().WithPerPage(1).WithFilter("space_guids", spaceGUID))
	if err != nil {
		return 0, err
	}
	return raw.Pagination.TotalResults, nil
}

// getNativeOrgSpaces handles GET /pp/v1/cf/org/{cnsiGuid}/{orgGuid}/spaces.
//
// Returns spaces for one org as a single CAPI page passthrough. Caller's
// per_page/page forward verbatim to /v3/spaces?organization_guids={orgGuid};
// absent, V3 server defaults apply.
func (c *CloudFoundrySpecification) getNativeOrgSpaces(ctx *echo.Context) error {
	cnsiGUID := ctx.Param("cnsiGuid")
	orgGUID := ctx.Param("orgGuid")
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
		params := capi.NewQueryParams().
			WithPerPage(1).
			WithFilter("organization_guids", orgGUID)
		raw, lerr := listWithRouterFlapRetry(ctx.Request().Context(), "orgSpaces.counts", func() (*capi.ListResponse[capi.Space], error) {
			return cfClient.Spaces().List(ctx.Request().Context(), params)
		})
		if lerr != nil {
			return lerr
		}
		return ctx.JSON(http.StatusOK, StSpacesResponse{
			Resources:    []StSpace{},
			TotalResults: raw.Pagination.TotalResults,
		})
	}

	perPage, page, present := parsePerPageAndPage(ctx)
	params := applyPagingParams(
		capi.NewQueryParams().WithFilter("organization_guids", orgGUID),
		perPage, page, present,
	)
	raw, lerr := listWithRouterFlapRetry(ctx.Request().Context(), "orgSpaces.page", func() (*capi.ListResponse[capi.Space], error) {
		return cfClient.Spaces().List(ctx.Request().Context(), params)
	})
	if lerr != nil {
		return lerr
	}

	// Enrich with per-space app + route counts (mirror getNativeSpaces).
	spaceGUIDs := make([]string, 0, len(raw.Resources))
	for _, r := range raw.Resources {
		if r.GUID != "" {
			spaceGUIDs = append(spaceGUIDs, r.GUID)
		}
	}
	appCounts, _ := fetchAppCountsForSpaces(ctx, cfClient, spaceGUIDs)
	routeCounts, _ := fetchRouteCountsForSpaces(ctx, cfClient, spaceGUIDs)

	spaces := make([]StSpace, 0, len(raw.Resources))
	for _, r := range raw.Resources {
		s := toStSpace(r, cnsiGUID)
		s.AppCount = appCounts[r.GUID]
		s.RouteCount = routeCounts[r.GUID]
		spaces = append(spaces, s)
	}
	return ctx.JSON(http.StatusOK, StratosPagedResponse[StSpace]{
		Resources:  spaces,
		Pagination: BuildPaginationMeta(ctx, page, perPage, raw.Pagination.TotalResults),
	})
}
