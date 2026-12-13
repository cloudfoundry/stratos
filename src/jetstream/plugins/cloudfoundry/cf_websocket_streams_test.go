package cloudfoundry

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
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
	err := relayRecentLogsFromCache(func(msg *events.LogMessage) { got = append(got, string(msg.Message)) }, ac, "app-guid")
	if err != nil {
		t.Fatalf("relayRecentLogsFromCache: %v", err)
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
