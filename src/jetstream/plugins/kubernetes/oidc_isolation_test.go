package kubernetes

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	restclient "k8s.io/client-go/rest"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// jwt returns an unsigned token with the given expiry and a marker, enough for
// client-go, which only reads the exp claim.
func jwt(t *testing.T, marker string, exp time.Time) string {
	t.Helper()
	enc := func(v any) string {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return base64.RawURLEncoding.EncodeToString(b)
	}
	return enc(map[string]string{"alg": "none"}) + "." + enc(map[string]any{"exp": exp.Unix(), "m": marker}) + ".sig"
}

// fakeIssuer serves the discovery document and a refresh, counting refreshes.
type fakeIssuer struct {
	*httptest.Server
	refreshes atomic.Int32
	newIDTok  string
}

func newFakeIssuer(t *testing.T, idToken string) *fakeIssuer {
	t.Helper()
	f := &fakeIssuer{newIDTok: idToken}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"token_endpoint":%q}`, f.URL+"/token")
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		f.refreshes.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "access", "token_type": "Bearer",
			"refresh_token": "rotated-refresh", "id_token": f.newIDTok,
		})
	})
	f.Server = httptest.NewServer(mux)
	t.Cleanup(f.Close)
	return f
}

type recorder struct{ auth string }

func (r *recorder) RoundTrip(req *http.Request) (*http.Response, error) {
	r.auth = req.Header.Get("Authorization")
	return &http.Response{StatusCode: 200, Body: http.NoBody, Request: req}, nil
}

// oidcConfig is the rest config the console builds for one user's stored tokens.
func oidcConfig(issuer, idToken, refresh string) *restclient.Config {
	return &restclient.Config{
		Host: "https://cluster.example",
		AuthProvider: &clientcmdapi.AuthProviderConfig{
			Name: oidcAuthProviderName,
			Config: map[string]string{
				"client-id": "stratos", "idp-issuer-url": issuer,
				"id-token": idToken, "refresh-token": refresh,
			},
		},
	}
}

// send makes one request through the config's transport wrapper and returns
// the Authorization header the cluster would have seen.
func send(t *testing.T, cfg *restclient.Config) string {
	t.Helper()
	rec := &recorder{}
	rt := cfg.WrapTransport(rec)
	req := httptest.NewRequest(http.MethodGet, "https://cluster.example/api", nil)
	resp, err := rt.RoundTrip(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	_ = resp.Body.Close()
	return rec.auth
}

// Two users of one cluster with the same issuer and client ID each send their
// own token.
func TestEachUserSendsTheirOwnOIDCToken(t *testing.T) {
	issuer := newFakeIssuer(t, "unused")
	alice := jwt(t, "alice", time.Now().Add(time.Hour))
	bob := jwt(t, "bob", time.Now().Add(time.Hour))

	cfgAlice := oidcConfig(issuer.URL, alice, "alice-refresh")
	cfgBob := oidcConfig(issuer.URL, bob, "bob-refresh")
	if err := isolateOIDCProvider(cfgAlice); err != nil {
		t.Fatal(err)
	}
	if err := isolateOIDCProvider(cfgBob); err != nil {
		t.Fatal(err)
	}

	if got := send(t, cfgAlice); got != "Bearer "+alice {
		t.Errorf("alice sent %q", got)
	}
	if got := send(t, cfgBob); got != "Bearer "+bob {
		t.Errorf("bob sent alice's or no token: %q", got)
	}
	if cfgAlice.AuthProvider != nil || cfgBob.AuthProvider != nil {
		t.Error("the shared auth provider must be removed from the config")
	}
}

// What client-go does on its own, for comparison: the second config gets the
// first user's token. This is why isolateOIDCProvider exists.
func TestClientGoSharesTheProviderBetweenUsers(t *testing.T) {
	issuer := newFakeIssuer(t, "unused")
	alice := jwt(t, "alice-shared", time.Now().Add(time.Hour))
	bob := jwt(t, "bob-shared", time.Now().Add(time.Hour))
	cfgAlice := oidcConfig(issuer.URL, alice, "a")
	cfgBob := oidcConfig(issuer.URL, bob, "b")

	pa, err := restclient.GetAuthProvider(cfgAlice.Host, cfgAlice.AuthProvider, nil)
	if err != nil {
		t.Fatal(err)
	}
	pb, err := restclient.GetAuthProvider(cfgBob.Host, cfgBob.AuthProvider, nil)
	if err != nil {
		t.Fatal(err)
	}
	if pa != pb {
		t.Skip("client-go no longer shares the provider; the isolation is no longer needed")
	}
}

// An expired token is refreshed through the issuer's discovery document, the
// refreshed token is used, and it is kept for the next request.
func TestExpiredOIDCTokenIsRefreshedAndKept(t *testing.T) {
	fresh := jwt(t, "fresh", time.Now().Add(time.Hour))
	issuer := newFakeIssuer(t, fresh)
	expired := jwt(t, "expired", time.Now().Add(-time.Hour))

	cfg := oidcConfig(issuer.URL, expired, "old-refresh")
	if err := isolateOIDCProvider(cfg); err != nil {
		t.Fatal(err)
	}
	if got := send(t, cfg); got != "Bearer "+fresh {
		t.Fatalf("the expired token was not replaced, sent %q", got)
	}
	if got := send(t, cfg); got != "Bearer "+fresh {
		t.Fatalf("the refreshed token was dropped, sent %q", got)
	}
	if n := issuer.refreshes.Load(); n != 1 {
		t.Fatalf("refreshed %d times, want once", n)
	}

	// The same stored credentials, as built for the next request, reuse the
	// provider and its refreshed token instead of refreshing again.
	again := oidcConfig(issuer.URL, expired, "old-refresh")
	if err := isolateOIDCProvider(again); err != nil {
		t.Fatal(err)
	}
	if got := send(t, again); got != "Bearer "+fresh {
		t.Fatalf("the next config sent %q", got)
	}
	if n := issuer.refreshes.Load(); n != 1 {
		t.Fatalf("refreshed %d times, want once", n)
	}
}

// One user's refresh does not touch another user's token.
func TestRefreshForOneUserLeavesAnotherAlone(t *testing.T) {
	fresh := jwt(t, "fresh-for-carol", time.Now().Add(time.Hour))
	issuer := newFakeIssuer(t, fresh)
	carol := oidcConfig(issuer.URL, jwt(t, "carol-old", time.Now().Add(-time.Hour)), "carol-refresh")
	dave := jwt(t, "dave", time.Now().Add(time.Hour))
	daveCfg := oidcConfig(issuer.URL, dave, "dave-refresh")
	for _, c := range []*restclient.Config{carol, daveCfg} {
		if err := isolateOIDCProvider(c); err != nil {
			t.Fatal(err)
		}
	}
	if got := send(t, carol); got != "Bearer "+fresh {
		t.Fatalf("carol sent %q", got)
	}
	if got := send(t, daveCfg); got != "Bearer "+dave {
		t.Fatalf("dave sent %q", got)
	}
}

func TestOtherAuthIsLeftAlone(t *testing.T) {
	cfg := &restclient.Config{Host: "https://cluster.example", BearerToken: "static"}
	if err := isolateOIDCProvider(cfg); err != nil || cfg.WrapTransport != nil || cfg.BearerToken != "static" {
		t.Fatalf("a config without an OIDC provider must not change: %+v, %v", cfg, err)
	}
	if err := isolateOIDCProvider(nil); err != nil {
		t.Fatal(err)
	}
}
