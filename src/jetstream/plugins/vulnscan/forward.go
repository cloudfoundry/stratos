package vulnscan

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
)

// maxBody is the largest request body forwarded: the scanner's own limit.
const maxBody = 1 << 20

// allowed is every /v1 operation of the scanner's API, copied from
// the scanner's api/openapi.yaml at commit f0e585e. A path parameter
// matches one non-empty path segment. The forwarding route
// refuses everything else, so the browser cannot reach other scanner
// routes through Stratos with the viewer's token. Each of them only
// reads, the POST ones too (their body is the query), so send lets a lost
// request be repeated. One that changes something must not be repeated.
var allowed = []operation{
	route(http.MethodGet, "/v1/access"),
	route(http.MethodPost, "/v1/apps"),
	route(http.MethodGet, "/v1/apps/{guid}"),
	route(http.MethodGet, "/v1/apps/{guid}/history"),
	route(http.MethodGet, "/v1/apps/{guid}/history/{id}"),
	route(http.MethodPost, "/v1/buildpacks"),
	route(http.MethodGet, "/v1/cfs/{cf}/coverage"),
	route(http.MethodGet, "/v1/cfs/{cf}/unread-programs"),
	route(http.MethodPost, "/v1/cves"),
	route(http.MethodPost, "/v1/exports"),
	route(http.MethodPost, "/v1/findings"),
	route(http.MethodGet, "/v1/history/apps"),
	route(http.MethodPost, "/v1/org-summaries"),
	route(http.MethodPost, "/v1/packages"),
	route(http.MethodGet, "/v1/status"),
	route(http.MethodPost, "/v1/summary"),
}

// operation is a scanner operation: its method and a pattern over the
// escaped path.
type operation struct {
	method  string
	pattern *regexp.Regexp
}

var templateParam = regexp.MustCompile(`\{[a-z]+\}`)

// route turns a spec path template into an operation.
func route(method, template string) operation {
	parts := templateParam.Split(template, -1)
	for i, p := range parts {
		parts[i] = regexp.QuoteMeta(p)
	}
	return operation{method, regexp.MustCompile("^" + strings.Join(parts, "[^/]+") + "$")}
}

// coverage says why a Cloud Foundry has no answer, in the error body of
// the forwarding route.
type coverage string

const (
	coverageRefused      coverage = "refused"
	coverageUnreachable  coverage = "unreachable"
	coverageNotServed    coverage = "not_served"
	coverageNotConnected coverage = "not_connected"
)

// errorBody is the forwarding route's answer when the scanner gave none
// to pass on. The text is fixed here: it never carries a token, a URL
// query or user info.
type errorBody struct {
	Coverage coverage `json:"coverage"`
	Error    string   `json:"error"`
}

var coverageText = map[coverage]string{
	coverageRefused:      "the scanner refused your Cloud Foundry credentials",
	coverageUnreachable:  "the scanner could not be reached",
	coverageNotServed:    "no registered scanner serves this Cloud Foundry",
	coverageNotConnected: "you are not connected to this Cloud Foundry",
}

func noAnswer(c *echo.Context, status int, why coverage) error {
	return c.JSON(status, errorBody{Coverage: why, Error: coverageText[why]})
}

// forward passes the viewer's call to the scanner that serves the Cloud
// Foundry endpoint :cfGuid, as the viewer, and streams the answer back.
// Only the scanner API's own /v1 operations are forwarded. A refusal
// (401, 403) and a failure (no connection, 5xx) come back as the fixed
// error body; other scanner answers pass through with their status and
// body.
func (v *Vulnscan) forward(c *echo.Context) error {
	req := c.Request()
	cfGUID, path, ok := splitForwardPath(req.URL.EscapedPath())
	if !ok || !allowedCall(req.Method, path) {
		return c.JSON(http.StatusBadRequest, map[string]string{"error": "path not allowed"})
	}
	if req.ContentLength > maxBody {
		return c.JSON(http.StatusRequestEntityTooLarge, map[string]string{"error": "request too large"})
	}
	body, err := io.ReadAll(io.LimitReader(req.Body, maxBody+1))
	if err != nil {
		return c.JSON(http.StatusBadRequest, map[string]string{"error": "request body could not be read"})
	}
	if len(body) > maxBody {
		return c.JSON(http.StatusRequestEntityTooLarge, map[string]string{"error": "request too large"})
	}
	userGUID, err := v.portalProxy.GetSessionStringValue(c, "user_id")
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError,
			"Failed to get session user", "Failed to get session user: %v", err)
	}

	cf, ok := v.viewerCF(cfGUID, userGUID)
	if !ok {
		return noAnswer(c, http.StatusConflict, coverageNotConnected)
	}
	scanner, st, err := v.scannerFor(c, cf, userGUID)
	switch {
	case errors.Is(err, errNotConnected):
		return noAnswer(c, http.StatusConflict, coverageNotConnected)
	case err != nil:
		logFailure("could not find the scanner for a Cloud Foundry", err, "endpoint", cf.GUID)
		return noAnswer(c, http.StatusBadGateway, coverageUnreachable)
	case st == stateNotServed:
		return noAnswer(c, http.StatusNotFound, coverageNotServed)
	case st == stateUnreachable:
		return noAnswer(c, http.StatusBadGateway, coverageUnreachable)
	}
	// Served, or refused by this scanner: the call goes to it, and a
	// refusal comes back with the scanner's own status (401 or 403).

	pathAndQuery := path
	if req.URL.RawQuery != "" {
		pathAndQuery += "?" + req.URL.RawQuery
	}
	accept := req.Header.Get("Accept")
	if accept == "" {
		accept = "application/json"
	}
	res, err := v.send(c, cf, scanner, userGUID, req.Method, pathAndQuery, body, accept)
	if errors.Is(err, errNotConnected) {
		return noAnswer(c, http.StatusConflict, coverageNotConnected)
	}
	if err != nil {
		logFailure("a scanner call failed", err, "scanner", scanner.GUID)
		return noAnswer(c, http.StatusBadGateway, coverageUnreachable)
	}
	defer func() { _ = res.Body.Close() }()
	switch {
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		return noAnswer(c, res.StatusCode, coverageRefused)
	case res.StatusCode >= 500:
		slog.Warn("a scanner answered with a server error", "scanner", scanner.GUID, "status", res.StatusCode)
		return noAnswer(c, http.StatusBadGateway, coverageUnreachable)
	case res.StatusCode == http.StatusBadRequest:
		// A scanner that no longer serves the CF answers "unknown cf":
		// forget that it served it, and say so.
		if unknownCF(res) {
			v.dropLink(scanner.GUID, cf)
			return noAnswer(c, http.StatusNotFound, coverageNotServed)
		}
	}
	streamAnswer(c.Response(), res)
	return nil
}

// unknownCF says whether a scanner's 400 is {"error":"unknown cf"}. It
// reads the body (an error body is small) and puts it back for passing
// on.
func unknownCF(res *http.Response) bool {
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<10))
	res.Body = struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(body), res.Body), res.Body}
	if err != nil {
		return false
	}
	var answer struct {
		Error string `json:"error"`
	}
	return json.Unmarshal(body, &answer) == nil && answer.Error == "unknown cf"
}

// splitForwardPath takes the Cloud Foundry GUID and the scanner path from
// the escaped request path .../vulnscan/<cf guid>/<scanner path>. The
// scanner path stays escaped, so an encoded slash stays inside its
// segment.
func splitForwardPath(escaped string) (cfGUID, path string, ok bool) {
	i := strings.Index(escaped, "/vulnscan/")
	if i < 0 {
		return "", "", false
	}
	guid, rest, found := strings.Cut(escaped[i+len("/vulnscan/"):], "/")
	if !found {
		return "", "", false
	}
	guid, err := url.PathUnescape(guid)
	if err != nil || guid == "" {
		return "", "", false
	}
	return guid, "/" + rest, true
}

// allowedCall says whether method and the escaped path are one of the
// scanner's operations. A path with an empty segment or a dot segment,
// encoded or not, is refused before the patterns are tried.
func allowedCall(method, path string) bool {
	for _, seg := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		if seg == "" {
			return false
		}
		decoded, err := url.PathUnescape(seg)
		if err != nil {
			return false
		}
		for _, part := range strings.Split(decoded, "/") {
			if part == "." || part == ".." {
				return false
			}
		}
	}
	for _, a := range allowed {
		if a.method == method && a.pattern.MatchString(path) {
			return true
		}
	}
	return false
}

// viewerCF is the Cloud Foundry endpoint guid when the viewer may use it
// (a shared endpoint or the viewer's own) and holds a token for it.
func (v *Vulnscan) viewerCF(guid, userGUID string) (api.CNSIRecord, bool) {
	rec, err := v.portalProxy.GetCNSIRecord(guid)
	if err != nil || !viewerMayUse(&rec, userGUID) {
		return api.CNSIRecord{}, false
	}
	if t, ok := v.portalProxy.GetCNSITokenRecord(rec.GUID, userGUID); !ok || t.AuthToken == "" {
		return api.CNSIRecord{}, false
	}
	return rec, true
}

func viewerMayUse(rec *api.CNSIRecord, userGUID string) bool {
	return rec != nil && rec.CNSIType == "cf" && (rec.Creator == "" || rec.Creator == userGUID)
}

// answerTypes are the media types the scanner API answers with. Any
// other Content-Type, or none, reaches the browser as
// application/octet-stream, so a scanner's answer never renders as a
// document on the Stratos origin.
var answerTypes = []string{"application/json", "application/x-ndjson", "text/csv"}

// answerType is the Content-Type the browser gets for the scanner's
// value: the value itself (parameters kept) when its media type is one
// of answerTypes, else application/octet-stream.
func answerType(value string) string {
	mediaType, _, err := mime.ParseMediaType(value)
	if err == nil && slices.Contains(answerTypes, mediaType) {
		return value
	}
	return "application/octet-stream"
}

// streamAnswer copies the scanner's status, its Content-Type (see
// answerType) and Content-Disposition, and the body to w as the body
// arrives, then the trailers the scanner declared (an export's
// Export-Complete and Export-Rows). Every forwarded answer carries
// nosniff and a CSP that allows nothing and sandboxes the answer, which
// changes nothing for the pages' fetch calls. Stratos sets no CSP on
// /pp answers and the same nosniff on all of them, so these are the only
// values. An answer cut short ends without its trailers, so an export
// never reads as complete.
func streamAnswer(w http.ResponseWriter, res *http.Response) {
	h := w.Header()
	h.Set("Content-Type", answerType(res.Header.Get("Content-Type")))
	if value := res.Header.Get("Content-Disposition"); value != "" {
		h.Set("Content-Disposition", value)
	}
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	for name := range res.Trailer {
		h.Add("Trailer", name)
	}
	w.WriteHeader(res.StatusCode)
	flush := flusher(w)
	buf := make([]byte, 32<<10)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			flush()
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			slog.Debug("a scanner answer was cut short", "error", err)
			return
		}
	}
	for name, values := range res.Trailer {
		for _, value := range values {
			h.Add(name, value)
		}
	}
}

// flusher flushes w after each write when every writer in its chain can
// flush, down to the innermost one; otherwise it does nothing and a
// middleware that buffers the answer (Stratos's wire-size measurement,
// with diagnostics on) sends it whole. Echo's Response and its gzip
// writer claim to flush whatever they wrap, and panic when the writer
// under them cannot, so the chain is checked before the first flush.
func flusher(w http.ResponseWriter) func() {
	for u := w; ; {
		if r, ok := u.(*echo.Response); ok {
			u = r.ResponseWriter
			continue
		}
		switch u.(type) {
		case interface{ FlushError() error }, http.Flusher:
		default:
			return func() {}
		}
		inner, ok := u.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			rc := http.NewResponseController(w)
			return func() { _ = rc.Flush() }
		}
		u = inner.Unwrap()
	}
}

// foundation is a Cloud Foundry the viewer is connected to, and how it
// stands with the scanners.
type foundation struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	APIURL  string `json:"api_url"`
	Scanner state  `json:"scanner"`
}

type foundationsBody struct {
	Foundations []foundation `json:"foundations"`
	Unserved    int          `json:"unserved"`
}

// foundationProbes bounds how many of a viewer's Cloud Foundry endpoints
// are asked about at once: enough that a slow scanner does not add up
// across CFs, few enough that one listing does not flood the scanners.
const foundationProbes = 4

// foundations lists the viewer's connected Cloud Foundry endpoints that a
// scanner serves, refused the viewer or could not be asked about; the
// ones no scanner serves are only counted. Endpoints the viewer holds no
// token for are left out. The endpoints are asked about side by side,
// foundationProbes at a time.
func (v *Vulnscan) foundations(c *echo.Context) error {
	userGUID, err := v.portalProxy.GetSessionStringValue(c, "user_id")
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError,
			"Failed to get session user", "Failed to get session user: %v", err)
	}
	endpoints, err := v.portalProxy.ListEndpoints()
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError,
			"Failed to list the endpoints", "Failed to list the endpoints: %v", err)
	}
	var cfs []*api.CNSIRecord
	for _, rec := range endpoints {
		if !viewerMayUse(rec, userGUID) {
			continue
		}
		if t, ok := v.portalProxy.GetCNSITokenRecord(rec.GUID, userGUID); !ok || t.AuthToken == "" {
			continue
		}
		cfs = append(cfs, rec)
	}

	states := make([]state, len(cfs))
	connected := make([]bool, len(cfs))
	slots := make(chan struct{}, foundationProbes)
	var wg sync.WaitGroup
	for i, rec := range cfs {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer func() { <-slots; wg.Done() }()
			_, st, err := v.scannerFor(c, *rec, userGUID)
			if errors.Is(err, errNotConnected) {
				return
			}
			if err != nil {
				logFailure("could not find the scanner for a Cloud Foundry", err, "endpoint", rec.GUID)
				st = stateUnreachable
			}
			states[i], connected[i] = st, true
		}()
	}
	wg.Wait()

	out := foundationsBody{Foundations: []foundation{}}
	for i, rec := range cfs {
		if !connected[i] {
			continue
		}
		if states[i] == stateNotServed {
			out.Unserved++
			continue
		}
		// The canonical spelling the probe asked with: the pages send it
		// back to the scanner as cf.
		apiURL := ""
		if rec.APIEndpoint != nil {
			apiURL = normalizeAPI(rec.APIEndpoint.String())
		}
		out.Foundations = append(out.Foundations, foundation{ID: rec.GUID, Name: rec.Name, APIURL: apiURL, Scanner: states[i]})
	}
	slices.SortFunc(out.Foundations, func(a, b foundation) int {
		if n := strings.Compare(a.Name, b.Name); n != 0 {
			return n
		}
		return strings.Compare(a.ID, b.ID)
	})
	return c.JSON(http.StatusOK, out)
}
