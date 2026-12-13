package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"net/http"
	"strings"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

const (
	// ssoNonceCookie holds the random value that ties an SSO callback to the
	// browser that started the login. The identity provider hands the same
	// value back in the OAuth state parameter.
	ssoNonceCookie = "stratos_sso_nonce"
	ssoNonceMaxAge = 600
	ssoCallbackDir = "/pp/v1/auth"
)

// startSSONonce makes a new nonce, remembers it in a short-lived cookie and
// returns it for the authorize request.
func (p *portalProxy) startSSONonce(c *echo.Context) (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	nonce := base64.RawURLEncoding.EncodeToString(b)
	c.SetCookie(p.ssoNonceCookie(c, nonce, ssoNonceMaxAge))
	return nonce, nil
}

func (p *portalProxy) ssoNonceCookie(c *echo.Context, value string, maxAge int) *http.Cookie {
	secure := c.Request().TLS != nil ||
		strings.EqualFold(c.Request().Header.Get("X-Forwarded-Proto"), "https") ||
		(p.SessionStoreOptions != nil && p.SessionStoreOptions.Secure)
	return &http.Cookie{
		Name:     ssoNonceCookie,
		Value:    value,
		Path:     ssoCallbackDir,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   secure,
		// The callback is a top-level GET from the identity provider.
		SameSite: http.SameSiteLaxMode,
	}
}

// checkSSONonce requires that the callback carries, among its state values,
// the nonce this browser was given when the login started. The cookie is
// cleared either way: a nonce is good for one callback.
func (p *portalProxy) checkSSONonce(c *echo.Context) error {
	cookie, err := c.Cookie(ssoNonceCookie)
	c.SetCookie(p.ssoNonceCookie(c, "", -1))
	if err != nil || cookie.Value == "" {
		return ssoNonceError()
	}
	for _, v := range c.QueryParams()["state"] {
		if subtle.ConstantTimeCompare([]byte(v), []byte(cookie.Value)) == 1 {
			return nil
		}
	}
	return ssoNonceError()
}

func ssoNonceError() error {
	return api.NewHTTPShadowError(
		http.StatusUnauthorized,
		"SSO Login: this login was not started from this browser",
		"SSO Login: state nonce missing or not matching")
}
