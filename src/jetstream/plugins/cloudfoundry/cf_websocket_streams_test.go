package cloudfoundry

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	logcache "code.cloudfoundry.org/go-log-cache/v2"
	"github.com/cloudfoundry/sonde-go/events"
	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// The Doppler/Noaa connection carries the user's live CF OAuth bearer token, so
// it must honour the endpoint's SkipSSLValidation rather than hardcoding
// InsecureSkipVerify:true (which exposed the token to an on-path MITM).
func TestDopplerTLSConfigHonoursSkipSSLValidation(t *testing.T) {
	if c := dopplerTLSConfig(api.CNSIRecord{SkipSSLValidation: true}); !c.InsecureSkipVerify {
		t.Fatalf("expected InsecureSkipVerify=true when the endpoint sets SkipSSLValidation")
	}
	if c := dopplerTLSConfig(api.CNSIRecord{SkipSSLValidation: false}); c.InsecureSkipVerify {
		t.Fatalf("expected InsecureSkipVerify=false by default (regression: was hardcoded true)")
	}
}

func TestDopplerTLSConfigLoadsCACert(t *testing.T) {
	if c := dopplerTLSConfig(api.CNSIRecord{}); c.RootCAs != nil {
		t.Fatalf("expected no custom RootCAs when CACert is empty")
	}
	withCA := dopplerTLSConfig(api.CNSIRecord{CACert: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----"})
	if withCA.RootCAs == nil {
		t.Fatalf("expected RootCAs to be set when a CACert is provided")
	}
}

// The Log Stream tab opens with the recent lines log-cache still holds. Like
// `cf logs --recent`, they must be the NEWEST lines (read descending), relayed
// oldest first. Read ascending from time zero, log-cache returns the oldest
// lines it holds, and the tab then jumps from old lines to live output.
func TestRelayRecentLogsReadsNewestAndRelaysOldestFirst(t *testing.T) {
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/info":
			fmt.Fprint(w, `{"version":"3.0.0"}`)
		case strings.HasPrefix(r.URL.Path, "/api/v1/read/app-guid"):
			query = r.URL.RawQuery
			// A descending read returns the newest envelope first.
			var batch []string
			for _, ts := range []int{3, 2, 1} {
				payload := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("line %d", ts)))
				batch = append(batch, fmt.Sprintf(`{"timestamp":"%d","source_id":"app-guid","log":{"payload":"%s","type":"OUT"}}`, ts, payload))
			}
			fmt.Fprintf(w, `{"envelopes":{"batch":[%s]}}`, strings.Join(batch, ","))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	ac := &AuthorizedConsumer{
		logCacheClient: logcache.NewClient(srv.URL, logcache.WithHTTPClient(NewLogCacheHttpClient(srv.Client(), func() string { return "bearer test" }))),
	}
	var got []string
	err := relayRecentLogs(func(msg *events.LogMessage) { got = append(got, string(msg.Message)) }, ac, "app-guid", recentLogsPage)
	if err != nil {
		t.Fatalf("relayRecentLogs: %v", err)
	}
	if !strings.Contains(query, "descending=true") {
		t.Errorf("expected a descending read, got query %q", query)
	}
	if want := "line 1,line 2,line 3"; strings.Join(got, ",") != want {
		t.Errorf("relayed %q, want %q", strings.Join(got, ","), want)
	}
}

// log-cache's address comes from the API root's log_cache link. The old
// "api.sys." swap did nothing on a system domain named anything else, so the
// recent-lines read went to the CF API host and got a 404.
func TestLogCacheAddressPrefersTheAPIRootLink(t *testing.T) {
	cases := []struct{ api, link, want string }{
		{"https://api.system.example.com", "https://log-cache.system.example.com", "https://log-cache.system.example.com"},
		{"https://api.sys.example.com", "", "https://log-cache.sys.example.com"},
		{"https://api.system.example.com", "", "https://api.system.example.com"},
	}
	for _, c := range cases {
		if got := logCacheAddress(c.api, c.link); got != c.want {
			t.Errorf("logCacheAddress(%q, %q) = %q, want %q", c.api, c.link, got, c.want)
		}
	}
}

func TestAPIRootLogCacheLink(t *testing.T) {
	root := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"links":{"log_cache":{"href":"https://log-cache.system.example.com"}}}`)
	}))
	defer root.Close()
	if got := apiRootLogCacheLink(root.Client(), root.URL); got != "https://log-cache.system.example.com" {
		t.Errorf("link = %q", got)
	}

	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "nope", http.StatusBadGateway)
	}))
	defer down.Close()
	if got := apiRootLogCacheLink(down.Client(), down.URL); got != "" {
		t.Errorf("expected no link from a failing root, got %q", got)
	}
}

// fakeLogCache serves a descending log-cache read over lines with timestamps
// 1..total, honouring limit and an exclusive end_time. It answers 429 for a
// limit above maxLimit, and 401 for the first unauthorizedReads reads.
type fakeLogCache struct {
	total, maxLimit, unauthorizedReads int
	reads                              []string
}

func (f *fakeLogCache) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api/v1/info" {
		fmt.Fprint(w, `{"version":"3.0.0"}`)
		return
	}
	q := r.URL.Query()
	f.reads = append(f.reads, r.URL.RawQuery)
	if f.unauthorizedReads > 0 {
		f.unauthorizedReads--
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if f.maxLimit > 0 && limit > f.maxLimit {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	end := f.total + 1
	if e := q.Get("end_time"); e != "" {
		end, _ = strconv.Atoi(e)
	}
	var batch []string
	for ts := end - 1; ts >= 1 && len(batch) < limit; ts-- {
		payload := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("line %d", ts)))
		batch = append(batch, fmt.Sprintf(`{"timestamp":"%d","source_id":"app-guid","log":{"payload":"%s","type":"OUT"}}`, ts, payload))
	}
	fmt.Fprintf(w, `{"envelopes":{"batch":[%s]}}`, strings.Join(batch, ","))
}

func readFromFake(t *testing.T, f *fakeLogCache, lines int) ([]string, *AuthorizedConsumer) {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	ac := &AuthorizedConsumer{authToken: "bearer old"}
	ac.refreshToken = func() error { ac.authToken = "bearer new"; return nil }
	ac.logCacheClient = logcache.NewClient(srv.URL, logcache.WithHTTPClient(NewLogCacheHttpClient(srv.Client(), func() string { return ac.authToken })))
	var got []string
	if err := relayRecentLogs(func(msg *events.LogMessage) { got = append(got, string(msg.Message)) }, ac, "app-guid", lines); err != nil {
		t.Fatalf("relayRecentLogs: %v", err)
	}
	return got, ac
}

// Recovering lines that scrolled out of the log viewer pages back through
// log-cache 1000 at a time, newest first, and relays the newest N oldest first.
func TestRecentLogsPagesBackToTheRequestedLines(t *testing.T) {
	f := &fakeLogCache{total: 5000}
	got, _ := readFromFake(t, f, 2500)
	if len(got) != 2500 || got[0] != "line 2501" || got[2499] != "line 5000" {
		t.Fatalf("got %d lines, %q..%q; want line 2501..line 5000", len(got), first(got), last(got))
	}
	if len(f.reads) != 3 {
		t.Errorf("made %d reads, want 3 (1000+1000+500)", len(f.reads))
	}
}

// When log-cache holds fewer lines than asked, the walk stops at the oldest.
func TestRecentLogsStopsWhenLogCacheRunsOut(t *testing.T) {
	f := &fakeLogCache{total: 1500}
	got, _ := readFromFake(t, f, 5000)
	if len(got) != 1500 || got[0] != "line 1" || got[1499] != "line 1500" {
		t.Fatalf("got %d lines, %q..%q; want line 1..line 1500", len(got), first(got), last(got))
	}
	if len(f.reads) > 3 {
		t.Errorf("made %d reads after log-cache ran out", len(f.reads))
	}
}

// A 429 means the response was too large: halve the page, as `cf logs` does.
func TestRecentLogsHalvesThePageOn429(t *testing.T) {
	f := &fakeLogCache{total: 3000, maxLimit: 500}
	got, _ := readFromFake(t, f, 1000)
	if len(got) != 1000 || got[0] != "line 2001" || got[999] != "line 3000" {
		t.Fatalf("got %d lines, %q..%q; want line 2001..line 3000", len(got), first(got), last(got))
	}
}

// An expired token (401) is refreshed once and the read retried.
func TestRecentLogsRefreshesTheTokenOn401(t *testing.T) {
	f := &fakeLogCache{total: 10, unauthorizedReads: 1}
	got, ac := readFromFake(t, f, 1000)
	if len(got) != 10 || ac.authToken != "bearer new" {
		t.Fatalf("got %d lines with token %q; want 10 lines after a refresh", len(got), ac.authToken)
	}
}

func first(s []string) string {
	if len(s) == 0 {
		return ""
	}
	return s[0]
}

func last(s []string) string {
	if len(s) == 0 {
		return ""
	}
	return s[len(s)-1]
}

func TestRecentLogsLinesIsBounded(t *testing.T) {
	cases := map[string]int{"": 1000, "lots": 1000, "2500": 2500, "20": 100, "50000": 10000}
	for q, want := range cases {
		if got := recentLogsLines(q); got != want {
			t.Errorf("recentLogsLines(%q) = %d, want %d", q, got, want)
		}
	}
}
