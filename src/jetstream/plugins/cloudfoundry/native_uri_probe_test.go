package cloudfoundry

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeChain simulates a proxy chain with a fixed request-target ceiling.
func fakeChain(limit int) func(*http.Client, string, int) (bool, error) {
	return func(_ *http.Client, _ string, targetLen int) (bool, error) {
		return targetLen <= limit, nil
	}
}

func TestProbeURILimitBisect(t *testing.T) {
	t.Parallel()

	// An 8KB chain (the common default) — probed limit must land within
	// one granularity step below the true ceiling, never above it.
	limit, capped, requests, err := probeURILimit(nil, "https://api.example.com", fakeChain(8192))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if capped {
		t.Error("8KB chain must not report capped")
	}
	if limit > 8192 || limit < 8192-probeGranularityBytes {
		t.Errorf("probed limit %d outside (%d, %d]", limit, 8192-probeGranularityBytes, 8192)
	}
	if requests > 15 {
		t.Errorf("bisect took %d requests, expected a handful", requests)
	}

	// A chain accepting everything caps at the search maximum.
	limit, capped, _, err = probeURILimit(nil, "https://api.example.com", fakeChain(1<<20))
	if err != nil || !capped || limit != probeHiBytes {
		t.Errorf("wide-open chain: want capped at %d, got limit=%d capped=%v err=%v", probeHiBytes, limit, capped, err)
	}

	// A chain tighter than the floor is an explicit error, not a bogus 0.
	_, _, _, err = probeURILimit(nil, "https://api.example.com", fakeChain(1024))
	if err == nil {
		t.Error("sub-floor chain must error")
	}
}

// A failed request's error quotes the whole URL, padding and all. The
// message keeps the URL but shortens the padding, so the diagnostics page
// shows where the probe went without thousands of a's.
func TestProbeURITargetLenShortensPaddingInError(t *testing.T) {
	t.Parallel()

	srv := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv.Close()

	_, err := probeURITargetLen(&http.Client{}, srv.URL, 2048)
	if err == nil {
		t.Fatal("expected a certificate error from an untrusted TLS server")
	}
	msg := err.Error()
	fill := 2048 - len("/v3/organizations?guids=")
	if !strings.Contains(msg, srv.URL+"/v3/organizations?guids=aaaa…aaaa (2024 characters)") {
		t.Errorf("error should keep the URL with shortened padding (fill %d), got %q", fill, msg)
	}
	if strings.Contains(msg, strings.Repeat("a", 10)) {
		t.Errorf("error still holds the padding: %q", msg)
	}
	if !strings.Contains(msg, "certificate") {
		t.Errorf("error should keep the cause, got %q", msg)
	}
}
