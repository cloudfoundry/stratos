package vulnscan

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"log"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	"github.com/labstack/echo/v5/middleware"
	"github.com/stretchr/testify/require"
)

func (p *stubProxy) GetCNSIRecord(guid string) (api.CNSIRecord, error) {
	if guid == p.cf.GUID {
		return p.cf, nil
	}
	for _, rec := range p.endpoints {
		if rec != nil && rec.GUID == guid {
			return *rec, nil
		}
	}
	return api.CNSIRecord{}, errors.New("no such endpoint")
}

// stratos serves the plugin's session routes where Stratos mounts them.
func stratos(t *testing.T, v *Vulnscan) *httptest.Server {
	t.Helper()
	e := echo.New()
	v.AddSessionGroupRoutes(e.Group("/pp/v1"))
	s := httptest.NewServer(e)
	t.Cleanup(s.Close)
	return s
}

// answer is what the browser got back from Stratos.
type answer struct {
	status  int
	body    string
	header  http.Header
	trailer http.Header
}

// browse makes the browser's call to the forwarding route for CF "cf";
// path is the scanner path and query.
func browse(t *testing.T, s *httptest.Server, method, path, body string) answer {
	t.Helper()
	return browseURL(t, s, method, s.URL+"/pp/v1/vulnscan/cf"+path, body, nil)
}

func browseURL(t *testing.T, s *httptest.Server, method, target, body string, header http.Header) answer {
	t.Helper()
	req, err := http.NewRequest(method, target, strings.NewReader(body))
	require.NoError(t, err)
	for k, vs := range header {
		req.Header[k] = vs
	}
	req.Header.Set("Cookie", "console-session=session-secret")
	req.Header.Set("X-Xsrf-Token", "xsrf-secret")
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := s.Client().Do(req)
	require.NoError(t, err)
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	require.NoError(t, err)
	return answer{status: res.StatusCode, body: string(b), header: res.Header, trailer: res.Trailer}
}

// requireCoverage checks the fixed error body: exactly coverage and error.
func requireCoverage(t *testing.T, a answer, status int, coverage string) {
	t.Helper()
	require.Equal(t, status, a.status, a.body)
	var got map[string]string
	require.NoError(t, json.Unmarshal([]byte(a.body), &got), a.body)
	require.Len(t, got, 2, a.body)
	require.Equal(t, coverage, got["coverage"], a.body)
	require.NotEmpty(t, got["error"], a.body)
	require.Equal(t, "application/json", strings.Split(a.header.Get("Content-Type"), ";")[0])
}

func forwarder(p *stubProxy, scanners ...*httptest.Server) *Vulnscan {
	for i, s := range scanners {
		p.endpoints = append(p.endpoints, scannerRecord(string(rune('a'+i)), s))
	}
	return &Vulnscan{portalProxy: p}
}

func TestForwardRefusesPathsOutsideTheSpec(t *testing.T) {
	sc := serving(t)
	p := newProxy()
	s := stratos(t, forwarder(p, sc.Server))

	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/v1/../healthz"},
		{http.MethodGet, "/v1/%2e%2e/healthz"},
		{http.MethodGet, "/healthz"},
		{http.MethodGet, "/metrics"},
		{http.MethodDelete, "/v1/summary"},
		{http.MethodPut, "/v1/summary"},
		{http.MethodGet, "/v1/summary"},
		{http.MethodPost, "/v1/status"},
		{http.MethodGet, "/v1/apps"},
		{http.MethodGet, "/v1/apps/x/y/z"},
		{http.MethodGet, "/v1/apps//history"},
		{http.MethodGet, "/v1/apps/x/"},
		{http.MethodGet, "/v1/apps/x%2F..%2F..%2Fhealthz"},
		{http.MethodGet, "/v1/apps/../history"},
		{http.MethodGet, "/v1/apps/%2E%2E/history"},
		{http.MethodGet, "/v1/apps/x/history/.."},
		{http.MethodGet, "/v1/cfs/./coverage"},
		{http.MethodPost, "/v1/summary/"},
		{http.MethodGet, "/v1/"},
	} {
		a := browse(t, s, tc.method, tc.path, "")
		require.Equal(t, http.StatusBadRequest, a.status, "%s %s", tc.method, tc.path)
		require.JSONEq(t, `{"error":"path not allowed"}`, a.body, "%s %s", tc.method, tc.path)
	}
	require.Zero(t, sc.requests(), "the scanner is never called")
}

func TestForwardTakesTheCountsByApp(t *testing.T) {
	require.True(t, allowedCall(http.MethodPost, "/v1/org-summaries"))
	require.False(t, allowedCall(http.MethodGet, "/v1/org-summaries"))
	require.True(t, allowedCall(http.MethodPost, "/v1/apps"))
	require.True(t, allowedCall(http.MethodGet, "/v1/cfs/https:%2F%2Fapi.example.com/unread-programs"))
	require.False(t, allowedCall(http.MethodPost, "/v1/cfs/https:%2F%2Fapi.example.com/unread-programs"))
	require.False(t, allowedCall(http.MethodPost, "/v1/apps/x"), "the calls below it are for GET")
}

func TestForwardRefusesLargeBody(t *testing.T) {
	sc := serving(t)
	p := newProxy()
	s := stratos(t, forwarder(p, sc.Server))

	a := browse(t, s, http.MethodPost, "/v1/summary", `{"cf":"`+strings.Repeat("x", 1<<20)+`"}`)
	require.Equal(t, http.StatusRequestEntityTooLarge, a.status)
	require.JSONEq(t, `{"error":"request too large"}`, a.body)
	require.Zero(t, sc.requests())

	// Exactly 1 MiB is the scanner's own limit, and passes.
	body := `{"cf":"` + strings.Repeat("x", 1<<20-9) + `"}`
	require.Len(t, body, 1<<20)
	a = browse(t, s, http.MethodPost, "/v1/summary", body)
	require.Equal(t, http.StatusOK, a.status)
}

func TestForwardKeepsEscapedPathAndQuery(t *testing.T) {
	sc := serving(t)
	p := newProxy()
	s := stratos(t, forwarder(p, sc.Server))

	cf := url.PathEscape("https://api.sys.example.com/")
	a := browse(t, s, http.MethodGet, "/v1/cfs/"+cf+"/coverage?scope=foundation&x=a%26b", "")
	require.Equal(t, http.StatusOK, a.status, a.body)
	require.JSONEq(t, `{"ok":true}`, a.body)
	require.Equal(t, "/v1/cfs/https:%2F%2Fapi.sys.example.com%2F/coverage?scope=foundation&x=a%26b", sc.paths[1])

	a = browse(t, s, http.MethodPost, "/v1/summary", `{"cf":"https://api.sys.example.com"}`)
	require.Equal(t, http.StatusOK, a.status, a.body)
	require.Equal(t, "/v1/summary", sc.paths[2])
	got := sc.headers[2]
	require.Equal(t, "bearer cf-token", got.Get("Authorization"))
	require.Empty(t, got.Values("Cookie"))
	require.Empty(t, got.Values("X-Xsrf-Token"))
}

func TestForwardRefusedBody(t *testing.T) {
	// Two 401s: the token is refreshed once and still refused.
	sc := newScanner(t, http.StatusUnauthorized)
	sc.body = `{"error":"invalid token"}`
	p := newProxy()
	a := browse(t, stratos(t, forwarder(p, sc.Server)), http.MethodPost, "/v1/summary", `{}`)
	requireCoverage(t, a, http.StatusUnauthorized, "refused")
	require.NotContains(t, a.body, "invalid token", "the scanner's text is not passed on")

	// A dead refresh token: the scanner's 401 is the answer.
	sc = newScanner(t, http.StatusUnauthorized)
	p = newProxy()
	p.refreshFails = true
	a = browse(t, stratos(t, forwarder(p, sc.Server)), http.MethodPost, "/v1/summary", `{}`)
	requireCoverage(t, a, http.StatusUnauthorized, "refused")

	// Served, then the token expires and cannot be refreshed.
	sc = newScanner(t, http.StatusOK, http.StatusUnauthorized)
	p = newProxy()
	p.refreshFails = true
	a = browse(t, stratos(t, forwarder(p, sc.Server)), http.MethodPost, "/v1/summary", `{}`)
	requireCoverage(t, a, http.StatusUnauthorized, "refused")

	// 403 keeps its status.
	sc = newScanner(t, http.StatusForbidden)
	p = newProxy()
	a = browse(t, stratos(t, forwarder(p, sc.Server)), http.MethodGet, "/v1/access?cf=x", "")
	requireCoverage(t, a, http.StatusForbidden, "refused")
}

func TestForwardPresentsClientCertificate(t *testing.T) {
	ca, dir := newCA(t), t.TempDir()
	certFile, keyFile := ca.writePair(t, dir, "stratos", "stratos")
	sc := unstartedScanner(t, http.StatusOK)
	sc.TLS = &tls.Config{ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: ca.pool()}
	sc.StartTLS()

	// Without a certificate the handshake fails: unreachable.
	s := stratos(t, forwarder(newProxy(), sc.Server))
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusBadGateway, "unreachable")
	require.Zero(t, sc.requests())

	v := forwarder(newProxy(), sc.Server)
	v.clientCert = clientCertificate(envOf(map[string]string{
		"VULNSCAN_CLIENT_CERT_FILE": certFile,
		"VULNSCAN_CLIENT_KEY_FILE":  keyFile,
	}))
	a := browse(t, stratos(t, v), http.MethodPost, "/v1/summary", `{}`)
	require.Equal(t, http.StatusOK, a.status, a.body)
	require.JSONEq(t, `{"ok":true}`, a.body)
	require.Equal(t, 2, sc.requests(), "the probe and the call")
}

func TestForwardMapsFailures(t *testing.T) {
	// A served scanner that is gone by the next call.
	sc := serving(t)
	p := newProxy()
	s := stratos(t, forwarder(p, sc.Server))
	require.Equal(t, http.StatusOK, browse(t, s, http.MethodPost, "/v1/summary", `{}`).status)
	sc.Close()
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusBadGateway, "unreachable")

	// A scanner that never answered.
	gone := serving(t)
	gone.Close()
	s = stratos(t, forwarder(newProxy(), gone.Server))
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusBadGateway, "unreachable")

	// Scanner 5xx: the probe is served, the call fails.
	for _, status := range []int{http.StatusInternalServerError, http.StatusServiceUnavailable} {
		sc := newScanner(t, http.StatusOK, status)
		sc.body = `{"error":"access unavailable"}`
		s := stratos(t, forwarder(newProxy(), sc.Server))
		a := browse(t, s, http.MethodPost, "/v1/summary", `{}`)
		requireCoverage(t, a, http.StatusBadGateway, "unreachable")
		require.NotContains(t, a.body, "access unavailable", "%d: the scanner's body is not passed on", status)
	}

	// No scanner serves the CF.
	s = stratos(t, forwarder(newProxy(), notServing(t).Server))
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusNotFound, "not_served")
	s = stratos(t, forwarder(newProxy()))
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusNotFound, "not_served")

	// No token for the CF, with or without scanners, and an unknown CF.
	sc = serving(t)
	p = newProxy()
	p.token = api.TokenRecord{}
	s = stratos(t, forwarder(p, sc.Server))
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusConflict, "not_connected")
	p = newProxy()
	p.token = api.TokenRecord{}
	s = stratos(t, forwarder(p))
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/summary", `{}`), http.StatusConflict, "not_connected")
	s = stratos(t, forwarder(newProxy(), sc.Server))
	a := browseURL(t, s, http.MethodPost, s.URL+"/pp/v1/vulnscan/other/v1/summary", `{}`, nil)
	requireCoverage(t, a, http.StatusConflict, "not_connected")
	require.Zero(t, sc.requests())
}

func TestForwardPassesScannerErrorsThrough(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusNotFound, http.StatusRequestEntityTooLarge, http.StatusTooManyRequests} {
		sc := newScanner(t, http.StatusOK, status)
		sc.body = `{"error":"value too long"}`
		s := stratos(t, forwarder(newProxy(), sc.Server))
		a := browse(t, s, http.MethodPost, "/v1/findings", `{"cf":"x"}`)
		require.Equal(t, status, a.status)
		require.JSONEq(t, `{"error":"value too long"}`, a.body)
		require.Equal(t, "application/json", a.header.Get("Content-Type"))
	}
}

// exportScanner serves the probe and streams an export: one row, then it
// waits for release before the completion line and the trailers.
func exportScanner(t *testing.T, release <-chan struct{}) *scannerStub {
	s := &scannerStub{statuses: []int{http.StatusOK}}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.headers = append(s.headers, r.Header.Clone())
		s.paths = append(s.paths, r.URL.RequestURI())
		s.mu.Unlock()
		if r.URL.Path != "/v1/exports" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"ok":true}`)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		w.Header().Set("Content-Disposition", `attachment; filename="findings.ndjson"`)
		w.Header().Set("Set-Cookie", "scanner=1")
		w.Header().Add("Trailer", "Export-Complete")
		w.Header().Add("Trailer", "Export-Rows")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"vuln_id":"CVE-1"}`+"\n")
		w.(http.Flusher).Flush()
		<-release
		_, _ = io.WriteString(w, `{"complete":true,"rows":1}`+"\n")
		w.Header().Set("Export-Complete", "true")
		w.Header().Set("Export-Rows", "1")
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

func TestForwardStreamsExportWithTrailers(t *testing.T) {
	checkExport(t, stratos, true)
}

// checkExport asks for an export through the Stratos server that mount
// builds. The answer must carry the passed headers, the whole body and
// the trailers; with streamed, the first row must reach the browser
// while the scanner still holds the rest.
func checkExport(t *testing.T, mount func(*testing.T, *Vulnscan) *httptest.Server, streamed bool) {
	t.Helper()
	release := make(chan struct{})
	var once sync.Once
	releaseNow := func() { once.Do(func() { close(release) }) }
	if !streamed {
		releaseNow()
	}
	// The scanner holds the rest of the export until the first row has
	// reached the browser, or until the watchdog gives up.
	watchdog := time.AfterFunc(5*time.Second, releaseNow)
	t.Cleanup(func() { watchdog.Stop(); releaseNow() })
	sc := exportScanner(t, release)
	s := mount(t, forwarder(newProxy(), sc.Server))

	req, err := http.NewRequest(http.MethodPost, s.URL+"/pp/v1/vulnscan/cf/v1/exports", strings.NewReader(`{"cf":"x"}`))
	require.NoError(t, err)
	req.Header.Set("Accept", "application/x-ndjson")
	res, err := s.Client().Do(req)
	require.NoError(t, err)
	defer res.Body.Close()
	lines := bufio.NewReader(res.Body)
	first, err := lines.ReadString('\n')
	require.NoError(t, err)
	if streamed {
		inTime := watchdog.Stop()
		releaseNow()
		require.True(t, inTime, "the first row was held back until the export ended")
	}
	require.Equal(t, `{"vuln_id":"CVE-1"}`+"\n", first)

	require.Equal(t, http.StatusOK, res.StatusCode)
	require.Equal(t, "application/x-ndjson", res.Header.Get("Content-Type"))
	require.Equal(t, `attachment; filename="findings.ndjson"`, res.Header.Get("Content-Disposition"))
	require.Empty(t, res.Header.Values("Set-Cookie"), "only the listed headers pass")
	rest, err := io.ReadAll(lines)
	require.NoError(t, err)
	require.Equal(t, `{"complete":true,"rows":1}`+"\n", string(rest))
	require.Equal(t, "true", res.Trailer.Get("Export-Complete"))
	require.Equal(t, "1", res.Trailer.Get("Export-Rows"))
	require.Equal(t, "application/x-ndjson", sc.headers[1].Get("Accept"), "the browser's Accept is sent")
}

// bufferingWriter holds the whole answer and writes it when the handler
// is done, as Stratos's wire-size middleware does with diagnostics on. It
// has no Flush and no Unwrap.
type bufferingWriter struct {
	http.ResponseWriter
	buf    bytes.Buffer
	status int
}

func (w *bufferingWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
}

func (w *bufferingWriter) Write(p []byte) (int, error) { return w.buf.Write(p) }

func buffering(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		res, err := echo.UnwrapResponse(c.Response())
		if err != nil {
			return next(c)
		}
		orig := res.ResponseWriter
		bw := &bufferingWriter{ResponseWriter: orig}
		res.ResponseWriter = bw
		defer func() { res.ResponseWriter = orig }()
		if err := next(c); err != nil {
			return err
		}
		// Nothing reached this writer: gzip still holds a short answer
		// and sends it after this returns (as the wire-size middleware
		// allows for).
		if bw.status == 0 && bw.buf.Len() == 0 {
			return nil
		}
		if bw.status == 0 {
			bw.status = http.StatusOK
		}
		orig.WriteHeader(bw.status)
		_, err = orig.Write(bw.buf.Bytes())
		return err
	}
}

// stratosWith serves the plugin's session routes behind the given /pp
// middleware, in Stratos's order.
func stratosWith(mw ...echo.MiddlewareFunc) func(*testing.T, *Vulnscan) *httptest.Server {
	return func(t *testing.T, v *Vulnscan) *httptest.Server {
		t.Helper()
		e := echo.New()
		pp := e.Group("/pp")
		pp.Use(mw...)
		v.AddSessionGroupRoutes(pp.Group("/v1"))
		s := httptest.NewServer(e)
		t.Cleanup(s.Close)
		return s
	}
}

// Stratos puts gzip and, with diagnostics on, a buffering writer in front
// of every /pp route. Answers must arrive whole behind both, and stream
// behind gzip alone.
func TestForwardBehindGzipAndBufferingWriter(t *testing.T) {
	gzip := middleware.GzipWithConfig(middleware.GzipConfig{Level: 6, MinLength: 1024})
	for name, tc := range map[string]struct {
		mount    func(*testing.T, *Vulnscan) *httptest.Server
		streamed bool
	}{
		"gzip":           {stratosWith(gzip), true},
		"gzip+buffering": {stratosWith(gzip, buffering), false},
		"buffering":      {stratosWith(buffering), false},
	} {
		t.Run(name, func(t *testing.T) {
			big := `{"rows":["` + strings.Repeat("x", 4096) + `"]}`
			sc := newScanner(t, http.StatusOK)
			sc.body = big
			s := tc.mount(t, forwarder(newProxy(), sc.Server))
			a := browse(t, s, http.MethodPost, "/v1/findings", `{"cf":"x"}`)
			require.Equal(t, http.StatusOK, a.status, a.body)
			require.Equal(t, big, a.body)

			small := newScanner(t, http.StatusOK, http.StatusBadRequest)
			small.body = `{"error":"value too long"}`
			s = tc.mount(t, forwarder(newProxy(), small.Server))
			a = browse(t, s, http.MethodPost, "/v1/findings", `{"cf":"x"}`)
			require.Equal(t, http.StatusBadRequest, a.status)
			require.JSONEq(t, `{"error":"value too long"}`, a.body)

			checkExport(t, tc.mount, tc.streamed)
		})
	}
}

// lockedBuffer is a log sink that server goroutines may share.
type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// captureLogs is everything logged from level on until the test ends.
func captureLogs(t *testing.T, level slog.Level) *lockedBuffer {
	t.Helper()
	logs := &lockedBuffer{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: level})))
	t.Cleanup(func() { slog.SetDefault(old) })
	return logs
}

// Whenever the viewer is told that a scanner could not be reached, the
// log says why at a level an operator sees, without token or query.
func TestUnreachableScannerIsLoggedAsAWarning(t *testing.T) {
	const query = "?cf=query-secret"
	gone := serving(t)
	gone.Close()
	for name, tc := range map[string]struct {
		scanner *httptest.Server
		want    []string
	}{
		"no connection":             {gone.Server, []string{"scanner=a", "connection refused", "/v1/status"}},
		"lost request":              {newDroppingScanner(t, 10).Server, []string{"scanner=a", "/v1/findings", "EOF"}},
		"server error":              {newScanner(t, http.StatusOK, http.StatusInternalServerError).Server, []string{"scanner=a", "status=500"}},
		"server error to the probe": {newScanner(t, http.StatusServiceUnavailable).Server, []string{"scanner=a", "status=503"}},
	} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t, slog.LevelWarn)
			a := browse(t, stratos(t, forwarder(newProxy(), tc.scanner)), http.MethodPost, "/v1/findings"+query, `{}`)
			requireCoverage(t, a, http.StatusBadGateway, "unreachable")
			out := logs.String()
			require.Equal(t, 1, strings.Count(out, "level=WARN"), out)
			for _, want := range tc.want {
				require.Contains(t, out, want)
			}
			require.NotContains(t, out, "cf-token")
			require.NotContains(t, out, "query-secret")
			require.NotContains(t, out, "api.sys.example.com", "the probe's query")
		})
	}
}

// A page the person leaves gives its requests up: that says nothing about
// the scanner, so it is no warning.
func TestRequestGivenUpIsNoWarning(t *testing.T) {
	for name, held := range map[string]string{"the probe": "/v1/status", "the call": "/v1/findings"} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t, slog.LevelDebug)
			ctx, giveUp := context.WithCancel(context.Background())
			sc := &scannerStub{}
			sc.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				if r.URL.Path == held {
					giveUp()
					<-r.Context().Done()
					return
				}
				_, _ = io.WriteString(w, `{}`)
			}))
			sc.Config.ErrorLog = log.New(io.Discard, "", 0)
			sc.StartTLS()
			t.Cleanup(sc.Close)
			s := stratos(t, forwarder(newProxy(), sc.Server))

			req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.URL+"/pp/v1/vulnscan/cf/v1/findings", strings.NewReader(`{}`))
			require.NoError(t, err)
			_, err = s.Client().Do(req)
			require.ErrorIs(t, err, context.Canceled)

			require.Eventually(t, func() bool { return strings.Contains(logs.String(), "context canceled") },
				5*time.Second, 5*time.Millisecond, "the request is still logged")
			require.Contains(t, logs.String(), "level=DEBUG")
			require.NotContains(t, logs.String(), "level=WARN")
		})
	}
}

func TestTokenNeverInErrorsOrLogs(t *testing.T) {
	logs := captureLogs(t, slog.LevelDebug)

	const query = "?cf=query-secret"
	var bodies []string
	run := func(p *stubProxy, method, path string, scanners ...*httptest.Server) {
		a := browse(t, stratos(t, forwarder(p, scanners...)), method, path, "")
		require.GreaterOrEqual(t, a.status, 400, path)
		bodies = append(bodies, a.body)
	}

	// Refused twice, refresh dead, 403, 5xx, unreachable, untrusted
	// certificate, not served, not connected, path refused.
	run(newProxy(), http.MethodGet, "/v1/status"+query, newScanner(t, http.StatusUnauthorized).Server)
	dead := newProxy()
	dead.refreshFails = true
	run(dead, http.MethodGet, "/v1/status"+query, newScanner(t, http.StatusOK, http.StatusUnauthorized).Server)
	run(newProxy(), http.MethodGet, "/v1/status"+query, newScanner(t, http.StatusForbidden).Server)
	run(newProxy(), http.MethodGet, "/v1/status"+query, newScanner(t, http.StatusOK, http.StatusInternalServerError).Server)
	closed := serving(t)
	closed.Close()
	run(newProxy(), http.MethodGet, "/v1/status"+query, closed.Server)
	untrusted, _ := privateCAScanner(t)
	wrongCA := newProxy()
	v := forwarder(wrongCA, untrusted.Server)
	wrongCA.endpoints[0].CACert = caPEM(serving(t).Server)
	a := browse(t, stratos(t, v), http.MethodGet, "/v1/status"+query, "")
	requireCoverage(t, a, http.StatusBadGateway, "unreachable")
	bodies = append(bodies, a.body)
	run(newProxy(), http.MethodGet, "/v1/status"+query, notServing(t).Server)
	none := newProxy()
	none.token = api.TokenRecord{}
	run(none, http.MethodGet, "/v1/status"+query, serving(t).Server)
	run(newProxy(), http.MethodGet, "/v1/../healthz"+query, serving(t).Server)

	out := logs.String()
	for _, secret := range []string{"cf-token", "fresh-token", "cf-refresh", "query-secret", "session-secret", "xsrf-secret"} {
		require.NotContains(t, out, secret, "logs")
		for _, b := range bodies {
			require.NotContains(t, b, secret, "body %s", b)
		}
	}
}

// tokenProxy gives the viewer a token for each CF GUID in tokens.
type tokenProxy struct {
	*stubProxy
	tokens map[string]bool
}

func (p *tokenProxy) GetCNSITokenRecord(cnsiGUID, userGUID string) (api.TokenRecord, bool) {
	if !p.tokens[cnsiGUID] || userGUID != "user-1" {
		return api.TokenRecord{}, false
	}
	return api.TokenRecord{AuthToken: "cf-token", TokenExpiry: time.Now().Add(time.Hour).Unix()}, true
}

func cfRecord(guid, name, apiURL, creator string) *api.CNSIRecord {
	u, _ := url.Parse(apiURL)
	return &api.CNSIRecord{GUID: guid, Name: name, CNSIType: "cf", APIEndpoint: u, Creator: creator}
}

func TestFoundationsListsServedAndCountsUnserved(t *testing.T) {
	// The scanner serves a, refuses e, fails on f and does not serve b.
	sc := &scannerStub{}
	sc.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sc.mu.Lock()
		sc.headers = append(sc.headers, r.Header.Clone())
		sc.paths = append(sc.paths, r.URL.RequestURI())
		sc.mu.Unlock()
		switch r.URL.Query().Get("cf") {
		case "https://api.a.example.com":
			_, _ = io.WriteString(w, `{}`)
		case "https://api.e.example.com":
			w.WriteHeader(http.StatusForbidden)
		case "https://api.f.example.com":
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":"unknown cf"}`)
		}
	}))
	sc.Config.ErrorLog = log.New(io.Discard, "", 0)
	sc.StartTLS()
	t.Cleanup(sc.Close)

	p := &tokenProxy{stubProxy: newProxy(), tokens: map[string]bool{"a": true, "b": true, "d": true, "e": true, "f": true}}
	p.endpoints = []*api.CNSIRecord{
		cfRecord("f", "F lab", "https://api.f.example.com", ""),
		cfRecord("a", "A lab", "https://api.a.example.com", ""),
		cfRecord("b", "B lab", "https://api.b.example.com", ""),
		cfRecord("c", "C no token", "https://api.c.example.com", ""),
		cfRecord("d", "D someone else's", "https://api.d.example.com", "user-2"),
		cfRecord("e", "E mine", "https://api.e.example.com", "user-1"),
		{GUID: "m", Name: "metrics", CNSIType: "metrics"},
		scannerRecord("s1", sc.Server),
	}
	s := stratos(t, &Vulnscan{portalProxy: p})

	a := browseURL(t, s, http.MethodGet, s.URL+"/pp/v1/vulnscan/foundations", "", nil)
	require.Equal(t, http.StatusOK, a.status, a.body)
	require.JSONEq(t, `{"foundations": [
		{"id": "a", "name": "A lab", "api_url": "https://api.a.example.com", "scanner": "served"},
		{"id": "e", "name": "E mine", "api_url": "https://api.e.example.com", "scanner": "refused"},
		{"id": "f", "name": "F lab", "api_url": "https://api.f.example.com", "scanner": "unreachable"}
	], "unserved": 1}`, a.body)
	for _, path := range sc.paths {
		require.NotContains(t, path, "api.c.", "a CF without a token is not probed")
		require.NotContains(t, path, "api.d.", "another user's CF is not probed")
	}

	// No CF at all: an empty list, not null.
	p.endpoints = nil
	a = browseURL(t, s, http.MethodGet, s.URL+"/pp/v1/vulnscan/foundations", "", nil)
	require.Equal(t, http.StatusOK, a.status)
	require.JSONEq(t, `{"foundations": [], "unserved": 0}`, a.body)
}

// typedScanner serves the probe and answers other calls with body and
// the Content-Type header set by setType.
func typedScanner(t *testing.T, setType func(http.Header), body string) *scannerStub {
	s := &scannerStub{}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.paths = append(s.paths, r.URL.RequestURI())
		s.mu.Unlock()
		if r.URL.Path == "/v1/status" {
			_, _ = io.WriteString(w, `{}`)
			return
		}
		setType(w.Header())
		_, _ = io.WriteString(w, body)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

// A scanner's answer never renders as a document on the Stratos origin:
// only the API's own media types pass, everything else becomes
// application/octet-stream, and every forwarded answer carries nosniff
// and a sandboxing CSP.
func TestForwardContentTypeOnlyFromTheAPI(t *testing.T) {
	const page = `<html><body><script>alert(document.cookie)</script></body></html>`
	for name, tc := range map[string]struct {
		setType func(http.Header)
		want    string
	}{
		"html":        {func(h http.Header) { h.Set("Content-Type", "text/html; charset=utf-8") }, "application/octet-stream"},
		"xhtml":       {func(h http.Header) { h.Set("Content-Type", "application/xhtml+xml") }, "application/octet-stream"},
		"svg":         {func(h http.Header) { h.Set("Content-Type", "image/svg+xml") }, "application/octet-stream"},
		"bad":         {func(h http.Header) { h.Set("Content-Type", "application/json; =") }, "application/octet-stream"},
		"none":        {func(h http.Header) { h["Content-Type"] = nil }, "application/octet-stream"},
		"sniffed":     {func(http.Header) {}, "application/octet-stream"},
		"json":        {func(h http.Header) { h.Set("Content-Type", "application/json") }, "application/json"},
		"json+params": {func(h http.Header) { h.Set("Content-Type", "Application/JSON; charset=utf-8") }, "Application/JSON; charset=utf-8"},
		"ndjson":      {func(h http.Header) { h.Set("Content-Type", "application/x-ndjson") }, "application/x-ndjson"},
		"csv":         {func(h http.Header) { h.Set("Content-Type", "text/csv; charset=utf-8") }, "text/csv; charset=utf-8"},
	} {
		t.Run(name, func(t *testing.T) {
			sc := typedScanner(t, tc.setType, page)
			s := stratos(t, forwarder(newProxy(), sc.Server))
			a := browse(t, s, http.MethodPost, "/v1/findings", `{"cf":"x"}`)
			require.Equal(t, http.StatusOK, a.status)
			require.Equal(t, page, a.body, "the body is passed unchanged")
			require.Equal(t, []string{tc.want}, a.header.Values("Content-Type"))
			require.Equal(t, []string{"nosniff"}, a.header.Values("X-Content-Type-Options"))
			require.Equal(t, []string{"default-src 'none'; sandbox"}, a.header.Values("Content-Security-Policy"))
		})
	}
}

// The viewer's CFs are asked about side by side: three CFs whose probes
// each take 300 ms answer in well under 900 ms, in the same order.
func TestFoundationsProbesConcurrently(t *testing.T) {
	sc := &scannerStub{}
	sc.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(300 * time.Millisecond)
		_, _ = io.WriteString(w, `{}`)
	}))
	sc.Config.ErrorLog = log.New(io.Discard, "", 0)
	sc.StartTLS()
	t.Cleanup(sc.Close)

	p := &tokenProxy{stubProxy: newProxy(), tokens: map[string]bool{"a": true, "b": true, "c": true}}
	p.endpoints = []*api.CNSIRecord{
		cfRecord("c", "C lab", "https://api.c.example.com", ""),
		cfRecord("a", "A lab", "https://api.a.example.com", ""),
		cfRecord("b", "B lab", "https://api.b.example.com", ""),
		scannerRecord("s1", sc.Server),
	}
	s := stratos(t, &Vulnscan{portalProxy: p})

	start := time.Now()
	a := browseURL(t, s, http.MethodGet, s.URL+"/pp/v1/vulnscan/foundations", "", nil)
	elapsed := time.Since(start)
	require.Equal(t, http.StatusOK, a.status, a.body)
	require.JSONEq(t, `{"foundations": [
		{"id": "a", "name": "A lab", "api_url": "https://api.a.example.com", "scanner": "served"},
		{"id": "b", "name": "B lab", "api_url": "https://api.b.example.com", "scanner": "served"},
		{"id": "c", "name": "C lab", "api_url": "https://api.c.example.com", "scanner": "served"}
	], "unserved": 0}`, a.body)
	require.Less(t, elapsed, 700*time.Millisecond, "probed one after another")
}

// A served CF that the scanner no longer knows: the kept link is dropped
// and the viewer gets not_served, not the scanner's 400.
func TestForwardUnknownCFDropsLink(t *testing.T) {
	sc := newScanner(t, http.StatusOK, http.StatusBadRequest)
	sc.body = `{"error":"unknown cf"}`
	v := forwarder(newProxy(), sc.Server)
	s := stratos(t, v)

	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/findings", `{"cf":"x"}`), http.StatusNotFound, "not_served")
	require.Equal(t, []string{"/v1/status?cf=" + url.QueryEscape("https://api.sys.example.com"), "/v1/findings"}, sc.paths)

	// The next call asks again, and the scanner says not served.
	requireCoverage(t, browse(t, s, http.MethodPost, "/v1/findings", `{"cf":"x"}`), http.StatusNotFound, "not_served")
	require.Len(t, sc.paths, 3)
	require.Contains(t, sc.paths[2], "/v1/status?cf=")
}
