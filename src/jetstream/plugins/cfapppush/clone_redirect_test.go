package cfapppush

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// cloneTestServer serves git's first request. paths maps a request path
// (without /info/refs) to the Location it redirects to; a path not in the map
// answers 401 as a private repository does.
func cloneTestServer(t *testing.T, paths map[string]string) (host, port string) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		repo := strings.TrimSuffix(r.URL.Path, "/info/refs")
		if loc, ok := paths[repo]; ok {
			http.Redirect(w, r, loc, http.StatusMovedPermanently)
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	return u.Hostname(), u.Port()
}

// useTestResolver makes every name in names resolve to the loopback address
// the test server is on, and the metadata address to itself, which is the
// only blocked one.
func useTestResolver(t *testing.T, names ...string) {
	t.Helper()
	oldLookup, oldBlocked := lookupHost, isBlockedCloneIP
	t.Cleanup(func() { lookupHost, isBlockedCloneIP = oldLookup, oldBlocked })
	lookupHost = func(host string) ([]net.IP, error) {
		for _, n := range names {
			if host == n {
				return []net.IP{net.ParseIP("127.0.0.1")}, nil
			}
		}
		return []net.IP{net.ParseIP("169.254.169.254")}, nil
	}
	isBlockedCloneIP = func(ip net.IP) bool { return ip.Equal(net.ParseIP("169.254.169.254")) }
}

func TestCloneURLIsPinnedToTheCheckedAddress(t *testing.T) {
	useTestResolver(t, "git.test")
	_, port := cloneTestServer(t, nil)
	raw := "http://git.test:" + port + "/org/repo.git"

	final, pin, err := followCloneRedirects(raw, []string{"http", "https"}, false, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if final != raw {
		t.Errorf("url changed: %q", final)
	}
	if want := "git.test:" + port + ":127.0.0.1"; pin != want {
		t.Errorf("pin = %q, want %q", pin, want)
	}
}

func TestCloneFollowsARedirectOnTheSameHost(t *testing.T) {
	useTestResolver(t, "git.test")
	_, port := cloneTestServer(t, map[string]string{"/org/repo": "/org/repo.git"})

	final, _, err := followCloneRedirects("http://git.test:"+port+"/org/repo", []string{"http"}, false, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if want := "http://git.test:" + port + "/org/repo.git"; final != want {
		t.Errorf("final = %q, want %q", final, want)
	}
}

func TestCloneRefusesARedirectToABlockedAddress(t *testing.T) {
	useTestResolver(t, "git.test")
	_, port := cloneTestServer(t, map[string]string{"/org/repo": "http://metadata.test/latest"})

	_, _, err := followCloneRedirects("http://git.test:"+port+"/org/repo", []string{"http"}, false, 0, false)
	if err == nil || !strings.Contains(err.Error(), "not allowed") {
		t.Fatalf("expected a refusal, got %v", err)
	}
}

func TestCloneFollowsARedirectToAnotherCheckedHost(t *testing.T) {
	useTestResolver(t, "git.test", "mirror.test")
	_, port := cloneTestServer(t, map[string]string{})
	// the redirect target is the same server under another name
	_, port2 := cloneTestServer(t, map[string]string{"/org/repo": fmt.Sprintf("http://mirror.test:%s/org/repo", port)})

	final, pin, err := followCloneRedirects("http://git.test:"+port2+"/org/repo", []string{"http"}, false, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if want := "http://mirror.test:" + port + "/org/repo"; final != want {
		t.Errorf("final = %q, want %q", final, want)
	}
	if want := "mirror.test:" + port + ":127.0.0.1"; pin != want {
		t.Errorf("pin = %q, want %q", pin, want)
	}
}

func TestCloneRefusesToSendCredentialsToAnotherHost(t *testing.T) {
	useTestResolver(t, "git.test", "mirror.test")
	_, port := cloneTestServer(t, map[string]string{})
	_, port2 := cloneTestServer(t, map[string]string{"/org/repo": fmt.Sprintf("http://mirror.test:%s/org/repo", port)})
	raw := "http://git.test:" + port2 + "/org/repo"

	if _, _, err := followCloneRedirects(raw, []string{"http"}, false, 0, true); err == nil {
		t.Error("a redirect to another host was followed with an access token")
	}
	withUser := "http://user:pw@git.test:" + port2 + "/org/repo"
	if _, _, err := followCloneRedirects(withUser, []string{"http"}, false, 0, false); err == nil {
		t.Error("a redirect to another host was followed with credentials in the URL")
	}
}

func TestCloneStopsAtTheRedirectLimit(t *testing.T) {
	useTestResolver(t, "git.test")
	_, port := cloneTestServer(t, map[string]string{"/a": "/b", "/b": "/a"})

	_, _, err := followCloneRedirects("http://git.test:"+port+"/a", []string{"http"}, false, 3, false)
	if err == nil || !strings.Contains(err.Error(), "redirects more than 3") {
		t.Fatalf("expected the limit to apply, got %v", err)
	}
}

func TestCreateCmdPinsAddressAndRefusesGitRedirects(t *testing.T) {
	tmpl := vcsGit.createCmd[0]
	for _, want := range []string{"http.curloptResolve={resolve}", "http.followRedirects=false"} {
		if !strings.Contains(tmpl, want) {
			t.Errorf("createCmd lacks %q: %q", want, tmpl)
		}
	}
}
