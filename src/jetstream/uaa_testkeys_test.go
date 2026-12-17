package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// initTB lets package-level test fixtures use the helpers below: a failure
// there is a broken fixture, so it panics.
type initTB struct{ testing.TB }

func (initTB) Fatalf(format string, args ...interface{}) { panic(fmt.Sprintf(format, args...)) }

const mockUAAKeyID = "legacy-token-key"

var (
	mockUAAKeyOnce sync.Once
	mockUAAKey     *rsa.PrivateKey
)

// mockUAASigningKey is the key the mock UAA servers sign with and publish. It
// is generated once per test run.
func mockUAASigningKey(t testing.TB) *rsa.PrivateKey {
	mockUAAKeyOnce.Do(func() {
		k, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			t.Fatalf("could not generate a test signing key: %v", err)
		}
		mockUAAKey = k
	})
	return mockUAAKey
}

func mockRSAJWK(kid string, pub *rsa.PublicKey) map[string]string {
	return map[string]string{
		"kty": "RSA", "use": "sig", "alg": "RS256", "kid": kid,
		"n": base64.RawURLEncoding.EncodeToString(pub.N.Bytes()),
		"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(pub.E)).Bytes()),
	}
}

// mockTokenKeysBody is the /token_keys document of the default mock UAA key.
func mockTokenKeysBody(t testing.TB) string {
	body, _ := json.Marshal(map[string]interface{}{
		"keys": []map[string]string{mockRSAJWK(mockUAAKeyID, &mockUAASigningKey(t).PublicKey)},
	})
	return string(body)
}

// signTestToken signs claims the way a UAA does and returns the compact token.
func signTestToken(t testing.TB, method jwt.SigningMethod, key interface{}, kid string, claims jwt.MapClaims) string {
	tok := jwt.NewWithClaims(method, claims)
	if kid != "" {
		tok.Header["kid"] = kid
	}
	s, err := tok.SignedString(key)
	if err != nil {
		t.Fatalf("could not sign a test token: %v", err)
	}
	return s
}

func mockUserClaims(exp time.Time) jwt.MapClaims {
	return jwt.MapClaims{
		"user_id":   "88bceaa5-bdce-47b8-82f3-4afc14f266f9",
		"user_name": "admin",
		"scope":     []string{"openid", "cloud_controller.admin", "uaa.user", "stratos.admin"},
		"exp":       exp.Unix(),
		"iat":       time.Now().Unix(),
	}
}

// mockSignedUAAToken is a token signed with the default mock UAA key.
func mockSignedUAAToken(t testing.TB, exp time.Time) string {
	return signTestToken(t, jwt.SigningMethodRS256, mockUAASigningKey(t), mockUAAKeyID, mockUserClaims(exp))
}

// mockSignedUAAResponse is what the mock UAA servers answer on /oauth/token.
func mockSignedUAAResponse(t testing.TB) api.UAAResponse {
	tok := mockSignedUAAToken(t, time.Now().Add(24*time.Hour))
	return api.UAAResponse{AccessToken: tok, RefreshToken: tok}
}

// serveMockTokenKeys answers a /token_keys request with the default mock key.
// It reports whether the request was one.
func serveMockTokenKeys(t testing.TB, w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path != "/token_keys" {
		return false
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(mockTokenKeysBody(t)))
	return true
}

func pemPublicKey(t testing.TB, pub *rsa.PublicKey) string {
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatalf("could not encode a test key: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))
}

func mustParseURL(t testing.TB, s string) *url.URL {
	u, err := url.Parse(s)
	if err != nil {
		t.Fatalf("bad URL %q: %v", s, err)
	}
	return u
}
