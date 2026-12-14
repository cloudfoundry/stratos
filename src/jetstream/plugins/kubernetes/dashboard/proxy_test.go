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

func TestSetDashboardCookie(t *testing.T) {
	h := http.Header{}
	h.Add("Set-Cookie", "planted=1; Path=/")
	setDashboardCookie(h, false, "tok", "/pp/v1/apps/kubedash/ui/g")
	if got := h.Values("Set-Cookie"); len(got) != 0 {
		t.Fatalf("upstream cookie kept on a non-root page: %q", got)
	}

	h.Add("Set-Cookie", "planted=1; Path=/")
	setDashboardCookie(h, true, "tok", "/pp/v1/apps/kubedash/ui/g")
	got := h.Values("Set-Cookie")
	want := "jweToken=tok; Path=/pp/v1/apps/kubedash/ui/g; Secure; SameSite=Strict"
	if len(got) != 1 || got[0] != want {
		t.Fatalf("root cookies = %q, want [%q]", got, want)
	}
}
