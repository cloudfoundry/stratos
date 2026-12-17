package main

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

const (
	// Defaults for UAA_TOKEN_KEYS_CACHE_TTL_IN_SECS,
	// UAA_TOKEN_KEYS_REFRESH_INTERVAL_IN_SECS and UAA_TOKEN_CLOCK_SKEW_IN_SECS.
	defaultUAATokenKeysCacheTTLInSecs              = 3600
	defaultUAATokenKeysRefreshIntervalInSecs       = 30
	defaultUAATokenClockSkewInSecs                 = 60
	uaaTokenKeysMaxBody                      int64 = 1 << 20
)

// uaaVerifyKey is one key published by a UAA. Its type decides which signing
// algorithms it may verify; the algorithm named in a token's header never does.
type uaaVerifyKey struct {
	key crypto.PublicKey // *rsa.PublicKey, *ecdsa.PublicKey; unused for HMAC
	mac []byte           // shared secret, for UAAs that sign with a symmetric key
	// alg is the JOSE name the key publishes (for example RS256), or empty
	// when it publishes none or a UAA-specific name (SHA256withRSA).
	alg string
}

// allows reports whether a token signed with alg may be checked with this key.
// The key's own type fixes the family of algorithms; a name the key publishes
// narrows it further.
func (k uaaVerifyKey) allows(alg string) bool {
	var family []string
	switch pub := k.key.(type) {
	case *rsa.PublicKey:
		family = []string{"RS256", "RS384", "RS512"}
	case *ecdsa.PublicKey:
		switch pub.Curve {
		case elliptic.P256():
			family = []string{"ES256"}
		case elliptic.P384():
			family = []string{"ES384"}
		case elliptic.P521():
			family = []string{"ES512"}
		}
	default:
		if k.mac != nil {
			family = []string{"HS256", "HS384", "HS512"}
		}
	}
	if !slices.Contains(family, alg) {
		return false
	}
	return k.alg == "" || k.alg == alg
}

// uaaKeySet is the cached key list of one UAA.
type uaaKeySet struct {
	mu          sync.Mutex
	keys        map[string]uaaVerifyKey // by key id; "" when a key has none
	fetchedAt   time.Time               // last successful fetch
	attemptedAt time.Time               // last fetch attempt, successful or not
	lastErr     error
}

// uaaKeyCache holds the key lists of every UAA this process verifies tokens
// for: the console's own UAA and the UAA of each registered endpoint.
type uaaKeyCache struct {
	mu   sync.Mutex
	sets map[uaaKeySetID]*uaaKeySet
}

// uaaKeySetID names one cached key list. The TLS settings are part of it: one
// UAA can serve both the console and an endpoint registered with other
// settings, and keys read without verifying the UAA's certificate, or a read
// that failed because of a wrong CA, must not count for the others.
type uaaKeySetID struct {
	keysURL string
	skipSSL bool
	caCert  string
}

func (c *uaaKeyCache) set(id uaaKeySetID) *uaaKeySet {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sets == nil {
		c.sets = make(map[uaaKeySetID]*uaaKeySet)
	}
	s, ok := c.sets[id]
	if !ok {
		s = &uaaKeySet{}
		c.sets[id] = s
	}
	return s
}

// uaaTokenKeysURL turns a UAA token endpoint (https://uaa/oauth/token) into
// the address of its published signing keys (https://uaa/token_keys).
func uaaTokenKeysURL(tokenEndpoint string) (string, error) {
	if !tokenEndpointPattern.MatchString(tokenEndpoint) {
		return "", fmt.Errorf("invalid UAA token endpoint: %q", tokenEndpoint)
	}
	base, ok := strings.CutSuffix(tokenEndpoint, "/oauth/token")
	if !ok {
		return "", fmt.Errorf("UAA token endpoint %q does not end in /oauth/token", tokenEndpoint)
	}
	return base + "/token_keys", nil
}

// uaaKeySource says where and how to read a UAA's keys.
type uaaKeySource struct {
	tokenEndpoint string
	skipSSL       bool
	caCert        string
	// client and secret are sent only when the UAA refuses an anonymous key
	// request, which is what a UAA with a symmetric signing key does.
	client string
	secret string
}

func (p *portalProxy) uaaKeyTTL() time.Duration {
	if s := p.Config.UAATokenKeysCacheTTLInSecs; s > 0 {
		return time.Duration(s) * time.Second
	}
	return defaultUAATokenKeysCacheTTLInSecs * time.Second
}

func (p *portalProxy) uaaKeyRefreshInterval() time.Duration {
	if s := p.Config.UAATokenKeysRefreshIntervalInSecs; s > 0 {
		return time.Duration(s) * time.Second
	}
	return defaultUAATokenKeysRefreshIntervalInSecs * time.Second
}

func (p *portalProxy) uaaClockSkew() time.Duration {
	if s := p.Config.UAATokenClockSkewInSecs; s > 0 {
		return time.Duration(s) * time.Second
	}
	return defaultUAATokenClockSkewInSecs * time.Second
}

// keyFor returns the key that signed a token with the given key id.
//
// The cached list is used while it is younger than the configured lifetime.
// A key id the list does not hold sends one fresh fetch, but never more than
// one per refresh interval, so a UAA that rotated its keys is followed and a
// stream of tokens with made-up key ids cannot flood the UAA. When a fetch
// fails the last good list stays in use: a UAA that is briefly unreachable
// does not stop logins or token refreshes for keys already known.
func (p *portalProxy) keyFor(src uaaKeySource, kid string) (uaaVerifyKey, error) {
	keysURL, err := uaaTokenKeysURL(src.tokenEndpoint)
	if err != nil {
		return uaaVerifyKey{}, err
	}
	s := p.uaaKeys.set(uaaKeySetID{keysURL: keysURL, skipSSL: src.skipSSL, caCert: src.caCert})
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()
	stale := s.keys == nil || now.Sub(s.fetchedAt) > p.uaaKeyTTL()
	if !stale {
		if k, ok := s.lookup(kid); ok {
			return k, nil
		}
	}
	// Either nothing is cached, the list is old, or the key id is new.
	if s.attemptedAt.IsZero() || now.Sub(s.attemptedAt) >= p.uaaKeyRefreshInterval() {
		s.attemptedAt = now
		keys, fetchErr := p.fetchUAAKeys(keysURL, src)
		if fetchErr != nil {
			s.lastErr = fetchErr
			slog.Warn("could not read the signing keys of the UAA", "url", keysURL, "error", fetchErr)
		} else {
			s.keys, s.fetchedAt, s.lastErr = keys, now, nil
		}
	}
	if k, ok := s.lookup(kid); ok {
		return k, nil
	}
	if s.keys == nil && s.lastErr != nil {
		return uaaVerifyKey{}, fmt.Errorf("the signing keys of the UAA are not available: %w", s.lastErr)
	}
	if s.keys != nil && len(s.keys) == 0 {
		return uaaVerifyKey{}, errors.New("the UAA published no signing keys")
	}
	return uaaVerifyKey{}, fmt.Errorf("the token was signed with a key the UAA does not publish (key id %q)", kid)
}

// lookup finds a key by id. A token without a key id is checked with the
// UAA's only key, when there is exactly one.
func (s *uaaKeySet) lookup(kid string) (uaaVerifyKey, bool) {
	if k, ok := s.keys[kid]; ok {
		return k, true
	}
	if kid == "" && len(s.keys) == 1 {
		for _, k := range s.keys {
			return k, true
		}
	}
	return uaaVerifyKey{}, false
}

// jwk is the part of a JSON web key that Stratos reads. UAA adds its own
// fields (value, alg names such as SHA256withRSA).
type jwk struct {
	Kty   string `json:"kty"`
	Alg   string `json:"alg"`
	Use   string `json:"use"`
	Kid   string `json:"kid"`
	N     string `json:"n"`
	E     string `json:"e"`
	Crv   string `json:"crv"`
	X     string `json:"x"`
	Y     string `json:"y"`
	Value string `json:"value"`
}

func (p *portalProxy) fetchUAAKeys(keysURL string, src uaaKeySource) (map[string]uaaVerifyKey, error) {
	status, body, err := p.getUAAKeysBody(keysURL, src, false)
	if err == nil && (status == http.StatusUnauthorized || status == http.StatusForbidden) && src.client != "" {
		// A UAA that signs with a symmetric key hands it only to a client
		// that proves who it is.
		status, body, err = p.getUAAKeysBody(keysURL, src, true)
	}
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("the UAA answered %d to the key request", status)
	}
	var doc struct {
		Keys []jwk `json:"keys"`
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		return nil, fmt.Errorf("the UAA key list is not valid JSON: %w", err)
	}
	keys := make(map[string]uaaVerifyKey, len(doc.Keys))
	for _, k := range doc.Keys {
		if k.Use != "" && k.Use != "sig" {
			continue
		}
		vk, err := parseJWK(k)
		if err != nil {
			slog.Warn("ignoring a UAA key Stratos cannot use", "kid", k.Kid, "error", err)
			continue
		}
		keys[k.Kid] = vk
	}
	return keys, nil
}

func (p *portalProxy) getUAAKeysBody(keysURL string, src uaaKeySource, authenticated bool) (int, []byte, error) {
	req, err := http.NewRequest(http.MethodGet, keysURL, nil)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if authenticated {
		req.SetBasicAuth(url.QueryEscape(src.client), url.QueryEscape(src.secret))
	}
	// The same client, CA and verify setting as the token request to this UAA.
	h := p.GetHttpClientForRequest(req, src.skipSSL, src.caCert)
	res, err := h.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, uaaTokenKeysMaxBody))
	if err != nil {
		return 0, nil, err
	}
	return res.StatusCode, body, nil
}

func parseJWK(k jwk) (uaaVerifyKey, error) {
	vk := uaaVerifyKey{}
	if strings.HasPrefix(k.Alg, "RS") || strings.HasPrefix(k.Alg, "ES") || strings.HasPrefix(k.Alg, "HS") {
		vk.alg = k.Alg
	}
	switch strings.ToUpper(k.Kty) {
	case "MAC", "OCT":
		if k.Value == "" {
			return vk, errors.New("a symmetric key without a value")
		}
		vk.mac = []byte(k.Value)
		if vk.alg != "" && !strings.HasPrefix(vk.alg, "HS") {
			vk.alg = ""
		}
		return vk, nil
	case "RSA":
		if k.N != "" && k.E != "" {
			n, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.N, "="))
			if err != nil {
				return vk, err
			}
			e, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.E, "="))
			if err != nil {
				return vk, err
			}
			ev := new(big.Int).SetBytes(e)
			if !ev.IsInt64() || ev.Int64() < 3 || ev.Int64() > 1<<31-1 {
				return vk, errors.New("unsupported RSA exponent")
			}
			vk.key = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(ev.Int64())}
			return vk, nil
		}
	case "EC":
		if k.X != "" && k.Y != "" {
			var curve elliptic.Curve
			switch k.Crv {
			case "P-256":
				curve = elliptic.P256()
			case "P-384":
				curve = elliptic.P384()
			case "P-521":
				curve = elliptic.P521()
			default:
				return vk, fmt.Errorf("unsupported curve %q", k.Crv)
			}
			x, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.X, "="))
			if err != nil {
				return vk, err
			}
			y, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.Y, "="))
			if err != nil {
				return vk, err
			}
			// Uncompressed point: 0x04, then both coordinates at full length.
			// Parsing it also refuses a point that is not on the curve.
			size := (curve.Params().BitSize + 7) / 8
			if len(x) > size || len(y) > size {
				return vk, errors.New("an EC key with coordinates that are too long")
			}
			point := make([]byte, 1+2*size)
			point[0] = 4
			copy(point[1+size-len(x):], x)
			copy(point[1+2*size-len(y):], y)
			pub, err := ecdsa.ParseUncompressedPublicKey(curve, point)
			if err != nil {
				return vk, err
			}
			vk.key = pub
			return vk, nil
		}
	}
	// UAA also publishes the key as a PEM public key.
	if block, _ := pem.Decode([]byte(k.Value)); block != nil {
		pub, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			return vk, err
		}
		switch pub.(type) {
		case *rsa.PublicKey, *ecdsa.PublicKey:
			vk.key = pub
			return vk, nil
		}
		return vk, fmt.Errorf("unsupported key type %T", pub)
	}
	return vk, fmt.Errorf("unsupported key type %q", k.Kty)
}

// verifyUAAToken checks the signature and lifetime of a token that a UAA just
// issued and returns the user information in it. The key comes from the UAA at
// src, which is the one the token was requested from, never from the token.
func (p *portalProxy) verifyUAAToken(tok string, src uaaKeySource) (*api.JWTUserTokenInfo, error) {
	accessToken := strings.TrimPrefix(tok, "bearer ")
	claims := jwt.MapClaims{}
	parsed, err := jwt.ParseWithClaims(accessToken, claims, func(t *jwt.Token) (interface{}, error) {
		alg := t.Method.Alg()
		if alg == "" || strings.EqualFold(alg, "none") {
			return nil, errors.New("unsigned tokens are not accepted")
		}
		kid, _ := t.Header["kid"].(string)
		k, err := p.keyFor(src, kid)
		if err != nil {
			return nil, err
		}
		if !k.allows(alg) {
			return nil, fmt.Errorf("the token is signed with %s, which the UAA key does not allow", alg)
		}
		if k.mac != nil {
			return k.mac, nil
		}
		return k.key, nil
	}, jwt.WithExpirationRequired(), jwt.WithLeeway(p.uaaClockSkew()))
	if err != nil {
		return nil, fmt.Errorf("the token could not be verified: %w", err)
	}
	if !parsed.Valid {
		return nil, errors.New("the token could not be verified")
	}

	u := &api.JWTUserTokenInfo{}
	u.UserGUID, _ = claims["user_id"].(string)
	u.UserName, _ = claims["user_name"].(string)
	if exp, err := claims.GetExpirationTime(); err == nil && exp != nil {
		u.TokenExpiry = exp.Unix()
	}
	switch scopes := claims["scope"].(type) {
	case []interface{}:
		for _, s := range scopes {
			if str, ok := s.(string); ok {
				u.Scope = append(u.Scope, str)
			}
		}
	case string:
		u.Scope = strings.Fields(scopes)
	}
	return u, nil
}
