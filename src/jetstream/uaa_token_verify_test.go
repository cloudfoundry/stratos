package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

// fakeUAA serves /token_keys like a UAA and counts the requests.
type fakeUAA struct {
	*httptest.Server
	mu        sync.Mutex
	keys      []map[string]string
	down      bool
	needsAuth bool // anonymous key requests get 401, as a UAA with a symmetric key answers
	fetches   int
	authed    int
}

func newFakeUAA(t *testing.T, keys ...map[string]string) *fakeUAA {
	f := &fakeUAA{keys: keys}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.URL.Path != "/token_keys" {
			http.NotFound(w, r)
			return
		}
		f.fetches++
		if f.down {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		if _, _, ok := r.BasicAuth(); ok {
			f.authed++
		} else if f.needsAuth {
			http.Error(w, "denied", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"keys": f.keys})
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeUAA) set(keys ...map[string]string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.keys = keys
}

func (f *fakeUAA) setDown(down bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.down = down
}

func (f *fakeUAA) fetchCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.fetches
}

func (f *fakeUAA) source() uaaKeySource {
	return uaaKeySource{tokenEndpoint: f.URL + "/oauth/token", client: "console", secret: "s3cret"}
}

func newKey(t *testing.T) *rsa.PrivateKey {
	k, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	return k
}

func verifyPP() *portalProxy {
	return &portalProxy{Config: api.PortalConfig{
		UAATokenKeysRefreshIntervalInSecs: 1,
	}}
}

func TestVerifyUAATokenAcceptsASignedToken(t *testing.T) {
	key := newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("k1", &key.PublicKey))
	tok := signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(time.Now().Add(time.Hour)))

	u, err := verifyPP().verifyUAAToken("bearer "+tok, uaa.source())
	require.NoError(t, err)
	require.Equal(t, "admin", u.UserName)
	require.Equal(t, "88bceaa5-bdce-47b8-82f3-4afc14f266f9", u.UserGUID)
	require.Contains(t, u.Scope, "stratos.admin")
	require.NotZero(t, u.TokenExpiry)
}

func TestVerifyUAATokenAcceptsPEMOnlyKey(t *testing.T) {
	// A UAA also publishes the key as a PEM public key in "value".
	key := newKey(t)
	jwk := mockRSAJWK("k1", &key.PublicKey)
	delete(jwk, "n")
	delete(jwk, "e")
	jwk["value"] = pemPublicKey(t, &key.PublicKey)
	uaa := newFakeUAA(t, jwk)
	tok := signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(time.Now().Add(time.Hour)))
	_, err := verifyPP().verifyUAAToken(tok, uaa.source())
	require.NoError(t, err)
}

func TestVerifyUAATokenRefusesTheWrongKey(t *testing.T) {
	good, other := newKey(t), newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("k1", &good.PublicKey))
	// Same key id, different private key.
	tok := signTestToken(t, jwt.SigningMethodRS256, other, "k1", mockUserClaims(time.Now().Add(time.Hour)))
	_, err := verifyPP().verifyUAAToken(tok, uaa.source())
	require.Error(t, err)
}

func TestVerifyUAATokenRefusesNone(t *testing.T) {
	key := newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("k1", &key.PublicKey))
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","kid":"k1"}`))
	claims, _ := json.Marshal(mockUserClaims(time.Now().Add(time.Hour)))
	body := base64.RawURLEncoding.EncodeToString(claims)
	for _, tok := range []string{hdr + "." + body + ".", hdr + "." + body + ".c2ln"} {
		_, err := verifyPP().verifyUAAToken(tok, uaa.source())
		require.Error(t, err)
	}
}

func TestVerifyUAATokenRefusesSymmetricSignatureWithAPublicKeyAsSecret(t *testing.T) {
	// The classic mix-up: the token says HS256 and is signed with the bytes of
	// the UAA's public key. The key is an RSA key, so only RS* may be used.
	key := newKey(t)
	jwk := mockRSAJWK("k1", &key.PublicKey)
	jwk["value"] = pemPublicKey(t, &key.PublicKey)
	delete(jwk, "alg") // the key names no algorithm: its type alone must refuse HS256
	uaa := newFakeUAA(t, jwk)
	tok := signTestToken(t, jwt.SigningMethodHS256, []byte(jwk["value"]), "k1", mockUserClaims(time.Now().Add(time.Hour)))
	_, err := verifyPP().verifyUAAToken(tok, uaa.source())
	require.Error(t, err)
}

func TestVerifyUAATokenRefusesAnAlgorithmThePublishedNameForbids(t *testing.T) {
	key := newKey(t)
	jwk := mockRSAJWK("k1", &key.PublicKey)
	jwk["alg"] = "RS256"
	uaa := newFakeUAA(t, jwk)
	tok := signTestToken(t, jwt.SigningMethodRS512, key, "k1", mockUserClaims(time.Now().Add(time.Hour)))
	_, err := verifyPP().verifyUAAToken(tok, uaa.source())
	require.Error(t, err)
}

func TestVerifyUAATokenOnlyUsesTheAlgorithmFamilyOfTheKey(t *testing.T) {
	// An RSA key that names no algorithm checks RS256/384/512 and nothing else,
	// whatever the token header asks for.
	key := newKey(t)
	jwk := mockRSAJWK("k1", &key.PublicKey)
	delete(jwk, "alg")
	uaa := newFakeUAA(t, jwk)
	claims := mockUserClaims(time.Now().Add(time.Hour))
	_, err := verifyPP().verifyUAAToken(signTestToken(t, jwt.SigningMethodRS384, key, "k1", claims), uaa.source())
	require.NoError(t, err)
	_, err = verifyPP().verifyUAAToken(signTestToken(t, jwt.SigningMethodPS256, key, "k1", claims), uaa.source())
	require.Error(t, err)
}

func TestVerifyUAATokenAcceptsUAASpecificAlgName(t *testing.T) {
	// Older UAAs publish "SHA256withRSA"; the key type decides then.
	key := newKey(t)
	jwk := mockRSAJWK("k1", &key.PublicKey)
	jwk["alg"] = "SHA256withRSA"
	uaa := newFakeUAA(t, jwk)
	tok := signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(time.Now().Add(time.Hour)))
	_, err := verifyPP().verifyUAAToken(tok, uaa.source())
	require.NoError(t, err)
}

func TestVerifyUAATokenChecksLifetime(t *testing.T) {
	key := newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("k1", &key.PublicKey))
	pp := verifyPP()

	expired := signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(time.Now().Add(-time.Hour)))
	_, err := pp.verifyUAAToken(expired, uaa.source())
	require.Error(t, err)

	// Inside the clock-skew allowance (default 60 s).
	justExpired := signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(time.Now().Add(-10*time.Second)))
	_, err = pp.verifyUAAToken(justExpired, uaa.source())
	require.NoError(t, err)

	noExp := mockUserClaims(time.Now())
	delete(noExp, "exp")
	_, err = pp.verifyUAAToken(signTestToken(t, jwt.SigningMethodRS256, key, "k1", noExp), uaa.source())
	require.Error(t, err)
}

func TestVerifyUAATokenFollowsKeyRotationOncePerInterval(t *testing.T) {
	oldKey, newK := newKey(t), newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("old", &oldKey.PublicKey))
	pp := verifyPP()
	exp := time.Now().Add(time.Hour)

	_, err := pp.verifyUAAToken(signTestToken(t, jwt.SigningMethodRS256, oldKey, "old", mockUserClaims(exp)), uaa.source())
	require.NoError(t, err)
	require.Equal(t, 1, uaa.fetchCount())

	// The UAA rotates: the new key is published, the old one is retired.
	uaa.set(mockRSAJWK("new", &newK.PublicKey))
	// The cache is still fresh, so the old key id is answered without a fetch.
	_, err = pp.verifyUAAToken(signTestToken(t, jwt.SigningMethodRS256, oldKey, "old", mockUserClaims(exp)), uaa.source())
	require.NoError(t, err)
	require.Equal(t, 1, uaa.fetchCount())

	// A token with the new key id is not in the cache: one fresh read.
	// The first attempt is inside the 1 s refresh interval of the first read,
	// so backdate that read to stand for time passing.
	pp.backdateKeyAttempts(uaa.source(), 5*time.Second)
	_, err = pp.verifyUAAToken(signTestToken(t, jwt.SigningMethodRS256, newK, "new", mockUserClaims(exp)), uaa.source())
	require.NoError(t, err)
	require.Equal(t, 2, uaa.fetchCount())

	// Unknown key ids in a row cause at most one more read per interval.
	for i := 0; i < 5; i++ {
		_, err = pp.verifyUAAToken(signTestToken(t, jwt.SigningMethodRS256, newK, "made-up", mockUserClaims(exp)), uaa.source())
		require.Error(t, err)
	}
	require.Equal(t, 2, uaa.fetchCount(), "unknown key ids inside the interval must not reach the UAA")
}

func TestVerifyUAATokenSurvivesABriefOutage(t *testing.T) {
	key := newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("k1", &key.PublicKey))
	pp := verifyPP()
	exp := time.Now().Add(time.Hour)
	tok := func() string {
		return signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(exp))
	}

	// Nothing cached and the UAA is down: the token cannot be checked.
	uaa.setDown(true)
	_, err := pp.verifyUAAToken(tok(), uaa.source())
	require.ErrorContains(t, err, "not available")

	// It comes back; once the retry interval has passed the check works.
	uaa.setDown(false)
	pp.backdateKeyAttempts(uaa.source(), 5*time.Second)
	_, err = pp.verifyUAAToken(tok(), uaa.source())
	require.NoError(t, err)

	// The cached list ages out and the UAA is down: the list in hand is used.
	pp.backdateKeyFetches(uaa.source(), 24*time.Hour)
	pp.backdateKeyAttempts(uaa.source(), 5*time.Second)
	uaa.setDown(true)
	_, err = pp.verifyUAAToken(tok(), uaa.source())
	require.NoError(t, err)
}

func TestVerifyUAATokenWithSymmetricKey(t *testing.T) {
	secret := "a-shared-signing-secret-of-some-length"
	mac := map[string]string{"kty": "MAC", "use": "sig", "alg": "HS256", "kid": "sym", "value": secret}
	claims := mockUserClaims(time.Now().Add(time.Hour))
	tok := signTestToken(t, jwt.SigningMethodHS256, []byte(secret), "sym", claims)

	// The UAA gives a symmetric key only to a client that authenticates.
	uaa := newFakeUAA(t, mac)
	uaa.needsAuth = true
	_, err := verifyPP().verifyUAAToken(tok, uaa.source())
	require.NoError(t, err)
	require.Equal(t, 1, uaa.authed, "the client credentials are sent only after the anonymous request was refused")

	// Without client credentials to offer there is no key: the token is refused.
	src := uaa.source()
	src.client, src.secret = "", ""
	_, err = verifyPP().verifyUAAToken(tok, src)
	require.Error(t, err)

	// A token HMAC-signed under another secret is refused.
	bad := signTestToken(t, jwt.SigningMethodHS256, []byte("another-secret"), "sym", claims)
	_, err = verifyPP().verifyUAAToken(bad, uaa.source())
	require.Error(t, err)
}

func TestVerifyUAATokenRefusesAMalformedKeyEndpoint(t *testing.T) {
	_, err := verifyPP().verifyUAAToken("a.b.c", uaaKeySource{tokenEndpoint: "https://uaa.example.com/somewhere"})
	require.Error(t, err)
	_, err = verifyPP().verifyUAAToken("a.b.c", uaaKeySource{tokenEndpoint: "https://user@uaa.example.com/oauth/token"})
	require.Error(t, err)
}

func TestUAATokenSettingsDefaultAndOverride(t *testing.T) {
	pc, err := loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"SESSION_STORE_SECRET": "x",
	})))
	require.NoError(t, err)
	require.Equal(t, defaultUAATokenKeysCacheTTLInSecs, pc.UAATokenKeysCacheTTLInSecs)
	require.Equal(t, defaultUAATokenKeysRefreshIntervalInSecs, pc.UAATokenKeysRefreshIntervalInSecs)
	require.Equal(t, defaultUAATokenClockSkewInSecs, pc.UAATokenClockSkewInSecs)

	pc, err = loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"SESSION_STORE_SECRET":                    "x",
		"UAA_TOKEN_KEYS_CACHE_TTL_IN_SECS":        "120",
		"UAA_TOKEN_KEYS_REFRESH_INTERVAL_IN_SECS": "7",
		"UAA_TOKEN_CLOCK_SKEW_IN_SECS":            "5",
	})))
	require.NoError(t, err)
	require.Equal(t, 120, pc.UAATokenKeysCacheTTLInSecs)
	require.Equal(t, 7, pc.UAATokenKeysRefreshIntervalInSecs)
	require.Equal(t, 5, pc.UAATokenClockSkewInSecs)
}

func (p *portalProxy) backdateKeyAttempts(src uaaKeySource, by time.Duration) {
	u, _ := uaaTokenKeysURL(src.tokenEndpoint)
	s := p.uaaKeys.set(uaaKeySetID{keysURL: u})
	s.mu.Lock()
	defer s.mu.Unlock()
	s.attemptedAt = s.attemptedAt.Add(-by)
}

func (p *portalProxy) backdateKeyFetches(src uaaKeySource, by time.Duration) {
	u, _ := uaaTokenKeysURL(src.tokenEndpoint)
	s := p.uaaKeys.set(uaaKeySetID{keysURL: u})
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fetchedAt = s.fetchedAt.Add(-by)
}

func TestVerifyUAATokenKeepsKeysApartByTLSSettings(t *testing.T) {
	// One UAA can be both the console's UAA and an endpoint registered with
	// Skip SSL. Keys read without verifying the certificate must not verify a
	// token for the caller that does verify it.
	key := newKey(t)
	uaa := newFakeUAA(t, mockRSAJWK("k1", &key.PublicKey))
	tok := signTestToken(t, jwt.SigningMethodRS256, key, "k1", mockUserClaims(time.Now().Add(time.Hour)))
	p := &portalProxy{Config: api.PortalConfig{UAATokenKeysRefreshIntervalInSecs: 3600}}

	skipping := uaa.source()
	skipping.skipSSL = true
	_, err := p.verifyUAAToken(tok, skipping)
	require.NoError(t, err)

	// The verifying caller reads the keys itself and gets the rotated list.
	other := newKey(t)
	uaa.set(mockRSAJWK("k1", &other.PublicKey))
	_, err = p.verifyUAAToken(tok, uaa.source())
	require.Error(t, err)
	require.Equal(t, 2, uaa.fetchCount())

	// A failed read with one CA does not hold back a read with another.
	uaa.setDown(true)
	wrongCA := uaa.source()
	wrongCA.caCert = "another CA"
	_, err = p.verifyUAAToken(tok, wrongCA)
	require.Error(t, err)
	uaa.setDown(false)
	uaa.set(mockRSAJWK("k1", &key.PublicKey))
	rightCA := uaa.source()
	rightCA.caCert = "the right CA"
	_, err = p.verifyUAAToken(tok, rightCA)
	require.NoError(t, err)
}

func TestVerifyUAATokenWithAnECKey(t *testing.T) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	point, err := key.PublicKey.Bytes() // 0x04, X, Y
	require.NoError(t, err)
	jwk := map[string]string{
		"kty": "EC", "use": "sig", "alg": "ES256", "kid": "ec1", "crv": "P-256",
		"x": base64.RawURLEncoding.EncodeToString(point[1:33]),
		"y": base64.RawURLEncoding.EncodeToString(point[33:]),
	}
	uaa := newFakeUAA(t, jwk)
	tok := signTestToken(t, jwt.SigningMethodES256, key, "ec1", mockUserClaims(time.Now().Add(time.Hour)))
	_, err = verifyPP().verifyUAAToken(tok, uaa.source())
	require.NoError(t, err)

	// A point that is not on the curve is not a key.
	jwk["y"] = jwk["x"]
	_, err = verifyPP().verifyUAAToken(tok, newFakeUAA(t, jwk).source())
	require.Error(t, err)
}
