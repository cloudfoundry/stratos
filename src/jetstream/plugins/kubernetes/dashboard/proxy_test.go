package dashboard

import (
	"net/http"
	"testing"
)

func TestScrubForwardedHeaders(t *testing.T) {
	h := http.Header{}
	h.Set("Cookie", "stratos_session=abc; jweToken=tok; other=1")
	h.Set("Authorization", "Bearer x")
	h.Set("X-Xsrf-Token", "y")
	h.Set("X-Cap-Request-Url", "z")
	h.Set("Accept", "text/html")
	scrubForwardedHeaders(h)
	if got := h.Get("Cookie"); got != "jweToken=tok" {
		t.Fatalf("cookie = %q", got)
	}
	for _, n := range []string{"Authorization", "X-Xsrf-Token", "X-Cap-Request-Url"} {
		if h.Get(n) != "" {
			t.Fatalf("%s not removed", n)
		}
	}
	if h.Get("Accept") == "" {
		t.Fatal("unrelated header dropped")
	}
}
