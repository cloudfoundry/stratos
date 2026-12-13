package vulnscan

import (
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/stretchr/testify/require"
)

func TestNormalizeAPI(t *testing.T) {
	for raw, want := range map[string]string{
		"https://API.sys.x/":           "https://api.sys.x",
		"https://api.sys.x:443":        "https://api.sys.x",
		"http://api.sys.x:80/":         "http://api.sys.x",
		"https://api.sys.x:8443":       "https://api.sys.x:8443",
		"https://api.sys.x/cf/":        "https://api.sys.x/cf",
		"HTTPS://Api.Sys.X:443/Cf/v3/": "https://api.sys.x/Cf/v3",
	} {
		require.Equal(t, want, normalizeAPI(raw), raw)
	}
}

// statusScanner answers /v1/status like a scanner: served (200), not served
// (400 unknown cf), or the given status and error text.
func statusScanner(t *testing.T, status int, errText string) *scannerStub {
	s := newScanner(t, status)
	if errText != "" {
		s.body = `{"error":"` + errText + `"}`
	}
	return s
}

func serving(t *testing.T) *scannerStub { return statusScanner(t, http.StatusOK, "") }
func notServing(t *testing.T) *scannerStub {
	return statusScanner(t, http.StatusBadRequest, "unknown cf")
}

func linksFor(p *stubProxy) *Vulnscan { return &Vulnscan{portalProxy: p} }

func lookup(t *testing.T, v *Vulnscan, p *stubProxy) (api.CNSIRecord, state) {
	t.Helper()
	rec, st, err := v.scannerFor(echoCtx(http.MethodGet, "/", ""), p.cf, "user-1")
	require.NoError(t, err)
	return rec, st
}

func TestScannerForPicksLowestServingGUID(t *testing.T) {
	a, b, c := notServing(t), serving(t), serving(t)
	p := newProxy()
	p.endpoints = []*api.CNSIRecord{
		scannerRecord("c", c.Server), scannerRecord("a", a.Server), scannerRecord("b", b.Server),
		{GUID: "0", CNSIType: "cf"},
	}
	v := linksFor(p)

	rec, st := lookup(t, v, p)
	require.Equal(t, stateServed, st)
	require.Equal(t, "b", rec.GUID)
	require.Equal(t, 1, a.requests())
	require.Equal(t, 1, b.requests())
	require.Zero(t, c.requests(), "the first serving scanner wins")
	require.Equal(t, []string{"/v1/status?cf=" + url.QueryEscape("https://api.sys.example.com")}, b.paths)
	require.Equal(t, []string{"bearer cf-token"}, b.auth(), "probed with the viewer's token")
}

func TestScannerForCachesServedAndNotServed(t *testing.T) {
	a, b := notServing(t), serving(t)
	p := newProxy()
	p.endpoints = []*api.CNSIRecord{scannerRecord("a", a.Server), scannerRecord("b", b.Server)}
	v := linksFor(p)

	for range 2 {
		rec, st := lookup(t, v, p)
		require.Equal(t, stateServed, st)
		require.Equal(t, "b", rec.GUID)
	}
	require.Equal(t, 1, a.requests(), "not served is cached")
	require.Equal(t, 1, b.requests(), "served is cached")

	// The cache is per CF API: another CF is probed afresh.
	p.cf.APIEndpoint, _ = url.Parse("https://api.sys.other.com")
	_, _ = lookup(t, v, p)
	require.Equal(t, 2, a.requests())
	require.Equal(t, 2, b.requests())

	// The same API spelled differently shares the entries.
	p.cf.APIEndpoint, _ = url.Parse("https://API.sys.other.com:443/")
	_, _ = lookup(t, v, p)
	require.Equal(t, 2, a.requests())
}

func TestScannerForDoesNotCacheRefusedOrUnreachable(t *testing.T) {
	closed := serving(t)
	closed.Close()
	for name, tc := range map[string]struct {
		stub *scannerStub
		want state
	}{
		"401":           {statusScanner(t, http.StatusUnauthorized, "invalid token"), stateRefused},
		"403":           {statusScanner(t, http.StatusForbidden, "forbidden"), stateRefused},
		"500":           {statusScanner(t, http.StatusInternalServerError, "boom"), stateUnreachable},
		"503":           {statusScanner(t, http.StatusServiceUnavailable, "access unavailable"), stateUnreachable},
		"400 other":     {statusScanner(t, http.StatusBadRequest, "value too long"), stateUnreachable},
		"no connection": {closed, stateUnreachable},
	} {
		p := newProxy()
		p.endpoints = []*api.CNSIRecord{scannerRecord("a", tc.stub.Server)}
		v := linksFor(p)
		before := tc.stub.requests()
		for range 2 {
			rec, st := lookup(t, v, p)
			require.Equal(t, tc.want, st, name)
			require.Equal(t, "a", rec.GUID, name)
		}
		if name != "no connection" {
			// 401 is retried once after a refresh, so two calls per probe.
			perProbe := 1
			if tc.stub.statuses[0] == http.StatusUnauthorized {
				perProbe = 2
			}
			require.Equal(t, before+2*perProbe, tc.stub.requests(), "%s: probed on every call", name)
		}
	}

	// A served scanner still wins over a refused one; with none served the
	// refusal is reported over not served.
	r, n := statusScanner(t, http.StatusForbidden, "forbidden"), notServing(t)
	p := newProxy()
	p.endpoints = []*api.CNSIRecord{scannerRecord("a", r.Server), scannerRecord("b", n.Server)}
	_, st := lookup(t, linksFor(p), p)
	require.Equal(t, stateRefused, st)

	p.endpoints = []*api.CNSIRecord{scannerRecord("b", n.Server)}
	rec, st := lookup(t, linksFor(p), p)
	require.Equal(t, stateNotServed, st)
	require.Empty(t, rec.GUID)
}

func TestScannerForNoTokenIsNotConnected(t *testing.T) {
	s := serving(t)
	p := newProxy()
	p.token = api.TokenRecord{}
	p.endpoints = []*api.CNSIRecord{scannerRecord("a", s.Server)}
	_, _, err := linksFor(p).scannerFor(echoCtx(http.MethodGet, "/", ""), p.cf, "user-1")
	require.ErrorIs(t, err, errNotConnected)
	require.Zero(t, s.requests())
}

func TestNotificationDropsLinks(t *testing.T) {
	a, b := serving(t), serving(t)
	p := newProxy()
	p.endpoints = []*api.CNSIRecord{scannerRecord("a", a.Server), scannerRecord("b", b.Server)}
	v := linksFor(p)

	rec, _ := lookup(t, v, p)
	require.Equal(t, "a", rec.GUID)

	// A CF notification clears the entries for its API.
	v.OnEndpointNotification(api.EndpointUpdateAction, &p.cf)
	_, _ = lookup(t, v, p)
	require.Equal(t, 2, a.requests())

	// Notifications for other endpoint types change nothing.
	v.OnEndpointNotification(api.EndpointUnregisterAction, &api.CNSIRecord{GUID: "a", CNSIType: "metrics"})
	_, _ = lookup(t, v, p)
	require.Equal(t, 2, a.requests())

	// Unregister scanner a: the next call probes b.
	gone := p.endpoints[0]
	p.endpoints = p.endpoints[1:]
	v.OnEndpointNotification(api.EndpointUnregisterAction, gone)
	rec, st := lookup(t, v, p)
	require.Equal(t, stateServed, st)
	require.Equal(t, "b", rec.GUID)
	require.Equal(t, 1, b.requests())

	// Registered again under the same GUID: probed again, not cached.
	p.endpoints = append([]*api.CNSIRecord{gone}, p.endpoints...)
	v.OnEndpointNotification(api.EndpointRegisterAction, gone)
	rec, _ = lookup(t, v, p)
	require.Equal(t, "a", rec.GUID)
	require.Equal(t, 3, a.requests())
}

// exactScanner serves only the CF whose API URL is spelled exactly cf, as
// the scanner compares the cf parameter with its configuration.
func exactScanner(t *testing.T, cf string) *scannerStub {
	s := &scannerStub{}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.headers = append(s.headers, r.Header.Clone())
		s.paths = append(s.paths, r.URL.RequestURI())
		s.mu.Unlock()
		if r.URL.Query().Get("cf") == cf {
			_, _ = io.WriteString(w, `{}`)
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":"unknown cf"}`)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

// A CF stored in another spelling of the scanner's URL is still served:
// the probe asks with the canonical spelling, and foundations hands the
// same spelling to the pages.
func TestCanonicalCFSpellingIsServed(t *testing.T) {
	sc := exactScanner(t, "https://api.sys.x")
	p := newProxy()
	p.cf.APIEndpoint, _ = url.Parse("https://API.sys.x:443/")
	p.endpoints = []*api.CNSIRecord{scannerRecord("a", sc.Server)}

	rec, st := lookup(t, linksFor(p), p)
	require.Equal(t, stateServed, st)
	require.Equal(t, "a", rec.GUID)
	require.Equal(t, []string{"/v1/status?cf=" + url.QueryEscape("https://api.sys.x")}, sc.paths)

	cfRec := p.cf
	p.endpoints = append(p.endpoints, &cfRec)
	s := stratos(t, linksFor(p))
	a := browseURL(t, s, http.MethodGet, s.URL+"/pp/v1/vulnscan/foundations", "", nil)
	require.Equal(t, http.StatusOK, a.status, a.body)
	require.JSONEq(t, `{"foundations": [{"id": "cf", "name": "", "api_url": "https://api.sys.x", "scanner": "served"}], "unserved": 0}`, a.body)
}

// Kept answers expire: a CF added to or removed from a scanner's
// configuration shows up without a restart.
func TestLinksExpire(t *testing.T) {
	a, b := notServing(t), serving(t)
	p := newProxy()
	p.endpoints = []*api.CNSIRecord{scannerRecord("a", a.Server), scannerRecord("b", b.Server)}
	v := linksFor(p)
	now := time.Now()
	v.now = func() time.Time { return now }

	_, st := lookup(t, v, p)
	require.Equal(t, stateServed, st)
	require.Equal(t, 1, a.requests())
	require.Equal(t, 1, b.requests())

	// Not served expires first; served is still kept.
	now = now.Add(linkNotServedTTL - time.Second)
	_, _ = lookup(t, v, p)
	require.Equal(t, 1, a.requests(), "not served still kept")
	now = now.Add(2 * time.Second)
	_, _ = lookup(t, v, p)
	require.Equal(t, 2, a.requests(), "not served asked again")
	require.Equal(t, 1, b.requests(), "served still kept")

	now = now.Add(linkServedTTL)
	_, st = lookup(t, v, p)
	require.Equal(t, stateServed, st)
	require.Equal(t, 2, b.requests(), "served asked again")
	require.Less(t, linkNotServedTTL, linkServedTTL)
}
