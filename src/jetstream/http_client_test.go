package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func TestGuardedDialControlBlocksInternalTargets(t *testing.T) {
	cases := []struct {
		address string
		blocked bool
	}{
		// Blocked: loopback and link-local (link-local covers the
		// 169.254.169.254 cloud metadata endpoint) are the SSRF escalation
		// targets the guard exists to stop.
		{"127.0.0.1:443", true},
		{"[::1]:6443", true},
		{"169.254.169.254:80", true},
		{"[fe80::1]:80", true},
		{"0.0.0.0:80", true},
		{"[::]:80", true},
		{"224.0.0.1:80", true},
		// Allowed: public and RFC1918 private ranges. Kubernetes API
		// servers legitimately live on private ranges, so those must pass.
		{"93.184.216.34:443", false},
		{"10.0.0.5:6443", false},
		{"192.168.1.10:6443", false},
		// Unparseable host must be rejected rather than dialed.
		{"not-an-ip:443", true},
	}

	for _, tc := range cases {
		err := guardedDialControl("tcp", tc.address, nil)
		if tc.blocked && err == nil {
			t.Errorf("expected %s to be blocked, got nil error", tc.address)
		}
		if !tc.blocked && err != nil {
			t.Errorf("expected %s to be allowed, got error: %v", tc.address, err)
		}
	}
}

// A client for an endpoint with a CA certificate must time out like the
// shared clients: the longer, mutating timeout for a mutating request.
// Not parallel: it changes the package's client settings.
func TestCACertClientUsesTheTimeoutForTheRequestKind(t *testing.T) {
	initializeHTTPClients(60, 120, 10)
	defer initializeHTTPClients(10, 10, 10) // as init in main_test.go sets them

	p := &portalProxy{}
	for _, mutating := range []bool{false, true} {
		shared := p.getHttpClient(false, "", mutating)
		withCA := p.getHttpClient(false, "not a PEM, the system pool is used", mutating)
		if withCA.Timeout != shared.Timeout {
			t.Errorf("mutating=%v: CA cert client timeout %v, shared client %v", mutating, withCA.Timeout, shared.Timeout)
		}
	}
	if got := p.getHttpClient(false, "", true).Timeout; got != 120*time.Second {
		t.Errorf("mutating shared client timeout %v, want 120s", got)
	}
}

// Requests to an endpoint with a CA certificate share one client (and so
// its transport's connections) per CA certificate and request kind.
func TestCACertClientIsReused(t *testing.T) {
	p := &portalProxy{}
	const ca = "a CA certificate for TestCACertClientIsReused"

	first := p.getHttpClient(false, ca, false)
	second := p.getHttpClient(false, ca, false)
	if first.Transport == nil || first.Transport != second.Transport {
		t.Errorf("expected the second request to reuse the client's transport")
	}

	mutating := p.getHttpClient(false, ca, true)
	if mutating.Timeout != time.Duration(defaultHTTPClientMutatingTimeout)*time.Second {
		t.Errorf("mutating client timeout %v, want the mutating timeout", mutating.Timeout)
	}
	other := p.getHttpClient(false, "another CA certificate", false)
	if other.Transport == first.Transport {
		t.Errorf("expected a different CA certificate to get its own client")
	}
}

// The shared clients follow a redirect within the same host but stop at a
// redirect to another host.
func TestSharedClientsRefuseCrossHostRedirects(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("other host reached"))
	}))
	defer other.Close()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/same-host":
			http.Redirect(w, r, "/final", http.StatusFound)
		case "/final":
			_, _ = w.Write([]byte("final"))
		default:
			// 127.0.0.1 and localhost are different host names
			http.Redirect(w, r, other.URL, http.StatusFound)
		}
	}))
	defer srv.Close()

	initializeHTTPClients(5, 5, 5)
	for name, client := range map[string]*http.Client{
		"standard": &httpClient, "skip-ssl": &httpClientSkipSSL,
		"mutating": &httpClientMutating, "ca": getHttpClientWIthCA("not a cert", false),
	} {
		res, err := client.Get(srv.URL + "/same-host")
		if err != nil {
			t.Errorf("%s: same-host redirect was refused: %v", name, err)
		} else {
			_ = res.Body.Close()
		}
		localhostURL := "http://localhost:" + srv.URL[len("http://127.0.0.1:"):] + "/elsewhere"
		if res, err := client.Get(localhostURL); err == nil {
			_ = res.Body.Close()
			t.Errorf("%s: cross-host redirect was followed", name)
		}
	}
}

func TestGuardedProxyFuncChecksTheRequestHost(t *testing.T) {
	proxy, _ := url.Parse("http://proxy.internal:3128")
	viaProxy := func(*http.Request) (*url.URL, error) { return proxy, nil }
	noProxy := func(*http.Request) (*url.URL, error) { return nil, nil }

	cases := []struct {
		target  string
		base    func(*http.Request) (*url.URL, error)
		blocked bool
	}{
		{"http://169.254.169.254/latest/meta-data/", viaProxy, true},
		{"http://127.0.0.1:8080/", viaProxy, true},
		{"https://[::1]/", viaProxy, true},
		{"http://localhost/", viaProxy, true},
		{"https://203.0.113.10/chart.tgz", viaProxy, false},
		{"https://10.1.2.3/chart.tgz", viaProxy, false},
		// not proxied: the dial control guards it, the proxy function does not
		{"http://169.254.169.254/", noProxy, false},
	}
	for _, c := range cases {
		req, _ := http.NewRequest(http.MethodGet, c.target, nil)
		got, err := guardedProxyFunc(c.base)(req)
		if (err != nil) != c.blocked {
			t.Errorf("%s: err = %v, want blocked %v", c.target, err, c.blocked)
		}
		if !c.blocked && c.base != nil && err == nil && got != nil && got.Host != proxy.Host {
			t.Errorf("%s: proxy = %v, want %v", c.target, got, proxy)
		}
	}
}
