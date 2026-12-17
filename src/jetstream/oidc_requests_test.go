package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/tokens"
	"github.com/cloudfoundry/stratos/src/jetstream/testutils"
)

// An issuer taken from a user's kubeconfig is refused when it is not a
// public-style https address, before any request is made.
func TestRefreshOidcTokenRefusesAnUnsafeIssuer(t *testing.T) {
	t.Parallel()

	meta, err := json.Marshal(api.OAuth2Metadata{IssuerURL: "https://169.254.169.254/latest"})
	if err != nil {
		t.Fatal(err)
	}
	store := &oidcStore{row: api.TokenRecord{AuthToken: "old", RefreshToken: "refresh-0", Metadata: string(meta)}}

	_, err = oidcProxy(store).RefreshOidcToken(true, testutils.MockCFGUID, testutils.MockAccount, "console-client", "console-secret", "https://uaa.example.com")
	if err == nil || !strings.Contains(err.Error(), "refused") {
		t.Fatalf("expected the issuer to be refused, got %v", err)
	}
}

// oidcStore is a token store holding one row. It records who the row was saved
// for, and the stores it stands in for are not needed here.
type oidcStore struct {
	api.TokenRepository
	api.EndpointRepository
	mu      sync.Mutex
	row     api.TokenRecord
	savedTo string
	reads   atomic.Int32
}

func (s *oidcStore) EndpointStore() (api.EndpointRepository, error) { return s, nil }
func (s *oidcStore) TokenStore() (api.TokenRepository, error)       { return s, nil }

func (s *oidcStore) Find(string, []byte) (api.CNSIRecord, error) {
	return api.CNSIRecord{}, errors.New("no endpoint record")
}

func (s *oidcStore) FindCNSITokenIncludeDisconnected(string, string, []byte) (api.TokenRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reads.Add(1)
	return s.row, nil
}

func (s *oidcStore) SaveCNSIToken(_, userGUID string, row api.TokenRecord, _ []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	shared := s.row.SystemShared
	s.row, s.savedTo = row, userGUID
	s.row.SystemShared = shared
	return nil
}

func oidcProxy(store *oidcStore) *portalProxy {
	pp := &portalProxy{}
	pp.SetStoreFactory(store)
	return pp
}

// oidcJWT is an unsigned token that expires in an hour.
func oidcJWT(t *testing.T, name string) string {
	t.Helper()
	claims, err := json.Marshal(map[string]any{"user_name": name, "exp": time.Now().Add(time.Hour).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	return "e30." + base64.RawURLEncoding.EncodeToString(claims) + ".sig"
}

// rotatingIdP answers refreshes, and takes each refresh token only once.
func rotatingIdP(t *testing.T, refreshes *atomic.Int32) *httptest.Server {
	t.Helper()
	var mu sync.Mutex
	current := "refresh-0"
	idp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.FormValue("refresh_token") != current {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		n := refreshes.Add(1)
		current = fmt.Sprintf("refresh-%d", n)
		_ = json.NewEncoder(w).Encode(api.UAAResponse{
			AccessToken: oidcJWT(t, "access"), RefreshToken: current, IDToken: oidcJWT(t, "id"),
		})
	}))
	t.Cleanup(idp.Close)
	return idp
}

// The Kubernetes API server accepts the ID token; an access token is meant for
// another audience. Connecting stores the ID token, so a refresh must too. A
// system-shared row is updated, not copied to the user who triggered this.
func TestRefreshOidcTokenSavesTheIDTokenUnderTheRowOwner(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name, owner string
		shared      bool
	}{
		{"own token", testutils.MockAccount, false},
		{"shared token", tokens.SystemSharedUserGuid, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var refreshes atomic.Int32
			idp := rotatingIdP(t, &refreshes)
			store := &oidcStore{row: api.TokenRecord{AuthToken: "old", RefreshToken: "refresh-0", SystemShared: tc.shared}}

			got, err := oidcProxy(store).RefreshOidcToken(true, testutils.MockCFGUID, testutils.MockAccount, "c", "s", idp.URL)
			if err != nil {
				t.Fatalf("RefreshOidcToken: %v", err)
			}
			if want := oidcJWT(t, "id"); got.AuthToken != want || store.row.AuthToken != want {
				t.Error("the ID token was not the one returned and saved")
			}
			if store.row.RefreshToken != "refresh-1" {
				t.Errorf("saved refresh token %q", store.row.RefreshToken)
			}
			if store.savedTo != tc.owner {
				t.Errorf("saved for %q, want %q", store.savedTo, tc.owner)
			}
		})
	}
}

// A page sends several requests at once. They must not all spend the same
// refresh token: a provider that rotates them takes each one only once.
func TestRefreshOidcTokenInParallelRefreshesOnce(t *testing.T) {
	t.Parallel()

	var refreshes atomic.Int32
	idp := rotatingIdP(t, &refreshes)
	store := &oidcStore{row: api.TokenRecord{AuthToken: "old", RefreshToken: "refresh-0", SystemShared: true}}
	pp := oidcProxy(store)

	// Every request reads the old row before any of them refreshes.
	mu := refreshMutex("parallel-endpoint", tokens.SystemSharedUserGuid)
	mu.Lock()
	var wg sync.WaitGroup
	for i := range 5 {
		wg.Go(func() {
			if _, err := pp.RefreshOidcToken(true, "parallel-endpoint", fmt.Sprintf("user-%d", i), "c", "s", idp.URL); err != nil {
				t.Errorf("RefreshOidcToken: %v", err)
			}
		})
	}
	for store.reads.Load() < 5 {
		time.Sleep(time.Millisecond)
	}
	mu.Unlock()
	wg.Wait()
	if n := refreshes.Load(); n != 1 {
		t.Errorf("refreshed %d times, want once", n)
	}
}

// issuerIdP serves a discovery document that names tokenEndpoint (or its own
// /protocol/token when empty) and answers a refresh with response.
func issuerIdP(t *testing.T, tokenEndpoint string, response map[string]any) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	idp := httptest.NewTLSServer(mux)
	t.Cleanup(idp.Close)
	if tokenEndpoint == "" {
		tokenEndpoint = idp.URL + "/realms/t/protocol/token"
	}
	mux.HandleFunc("GET /realms/t/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"token_endpoint": tokenEndpoint})
	})
	mux.HandleFunc("POST /realms/t/protocol/token", func(w http.ResponseWriter, r *http.Request) {
		id, secret, _ := r.BasicAuth()
		if id != "kube" || secret != "kube-secret" || r.FormValue("grant_type") != "refresh_token" || r.FormValue("refresh_token") != "old-refresh" {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(response)
	})
	return idp
}

func TestRefreshFromIssuer(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name          string
		tokenEndpoint string
		response      map[string]any
		wantRefresh   string
		wantErr       string
	}{
		{
			name:        "uses the token endpoint from the discovery document",
			response:    map[string]any{"access_token": "access", "id_token": "id", "refresh_token": "new-refresh"},
			wantRefresh: "new-refresh",
		},
		{
			name:        "keeps the refresh token when the provider does not rotate it",
			response:    map[string]any{"access_token": "access", "id_token": "id"},
			wantRefresh: "old-refresh",
		},
		{
			name:     "an answer without an ID token is an error",
			response: map[string]any{"access_token": "access"},
			wantErr:  "no ID token",
		},
		{
			name:          "a token endpoint without https is refused",
			tokenEndpoint: "http://idp.example.com/token",
			wantErr:       "https",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			idp := issuerIdP(t, tc.tokenEndpoint, tc.response)
			// A trailing slash is part of some issuers' names (Auth0).
			idToken, refreshToken, err := refreshFromIssuer(idp.Client(), idp.URL+"/realms/t/", "kube", "kube-secret", "old-refresh")
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("got error %v, want one naming %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if idToken != "id" || refreshToken != tc.wantRefresh {
				t.Errorf("got ID token %q and refresh token %q", idToken, refreshToken)
			}
		})
	}
}
