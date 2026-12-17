package main

import (
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

// Header to communicate the configured Cookie Domain
const StratosDomainHeader = "x-stratos-domain"

// Header to communicate any error during SSO
const StratosSSOErrorHeader = "x-stratos-sso-error"

// APIKeySkipperContextKey - name of a context key that indicates that valid API key was supplied
const APIKeySkipperContextKey = "valid_api_key"

// APIKeyHeader - API key authentication header name
const APIKeyHeader = "Authentication"

// APIKeyAuthScheme - API key authentication scheme
const APIKeyAuthScheme = "Bearer"

func handleSessionError(config api.PortalConfig, c *echo.Context, err error, doNotLog bool, msg string) error {
	slog.Debug("handleSessionError")

	var netOpErr *net.OpError
	if errors.As(err, &netOpErr) {
		if netOpErr.Op == "dial" && netOpErr.Net == "tcp" {
			return api.NewHTTPShadowError(
				http.StatusServiceUnavailable,
				"Service is currently unavailable",
				"Service is currently unavailable: %v", err,
			)
		}
	}

	if doNotLog {
		return api.NewHTTPShadowError(
			http.StatusUnauthorized,
			msg, "%s", msg,
		)
	}

	var logMessage = msg + ": %v"

	return api.NewHTTPShadowError(
		http.StatusUnauthorized,
		msg, logMessage, err,
	)
}

type (
	// Skipper - skipper function for middlewares
	Skipper func(*echo.Context) bool

	// MiddlewareConfig defines the config for the middleware.
	MiddlewareConfig struct {
		// Skipper defines a function to skip middleware.
		Skipper Skipper
	}
)

func (p *portalProxy) sessionMiddleware() echo.MiddlewareFunc {

	return p.sessionMiddlewareWithConfig(MiddlewareConfig{})
}

func (p *portalProxy) clearSessionCookie(c *echo.Context, setCookieDomain bool) {
	if setCookieDomain {
		// Tell the frontend what the Cookie Domain is so it can check if sessions will work
		// (used in verifySession)
		c.Response().Header().Set(StratosDomainHeader, p.Config.CookieDomain)
	}

	// Clear any session cookie
	cookie := new(http.Cookie)
	cookie.Name = p.SessionCookieName
	cookie.Value = ""
	cookie.Expires = time.Now().Add(-24 * time.Hour)
	cookie.Domain = p.SessionStoreOptions.Domain
	cookie.HttpOnly = p.SessionStoreOptions.HttpOnly
	cookie.Secure = p.SessionStoreOptions.Secure
	cookie.Path = p.SessionStoreOptions.Path
	cookie.MaxAge = 0
	c.SetCookie(cookie)
}

func (p *portalProxy) sessionMiddlewareWithConfig(config MiddlewareConfig) echo.MiddlewareFunc {
	// Default skipper function always returns false
	if config.Skipper == nil {
		config.Skipper = func(c *echo.Context) bool { return false }
	}

	return func(h echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			slog.Debug("sessionMiddleware")

			if config.Skipper(c) {
				slog.Debug("Skipping sessionMiddleware")
				return h(c)
			}

			p.removeEmptyCookie(c)

			userID, err := p.GetSessionValue(c, "user_id")
			if err == nil {
				if err = p.checkSessionStillValid(c); err == nil {
					c.Set("user_id", userID)
					return h(c)
				}
			}

			p.clearSessionCookie(c, false)
			return handleSessionError(p.Config, c, err, false, "User session could not be found")
		}
	}
}

func (p *portalProxy) xsrfMiddleware() echo.MiddlewareFunc {
	return p.xsrfMiddlewareWithConfig(MiddlewareConfig{})
}

func (p *portalProxy) xsrfMiddlewareWithConfig(config MiddlewareConfig) echo.MiddlewareFunc {
	// Default skipper function always returns false
	if config.Skipper == nil {
		config.Skipper = func(c *echo.Context) bool { return false }
	}

	return func(h echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			slog.Debug("xsrfMiddleware")

			if config.Skipper(c) {
				slog.Debug("Skipping xsrfMiddleware")
				return h(c)
			}

			// Only do this for mutating requests - i.e. we can ignore for GET or HEAD requests
			if c.Request().Method == "GET" || c.Request().Method == "HEAD" {
				return h(c)
			}

			// Routes registered with /apps are assumed to be web apps that do their own XSRF
			if strings.HasPrefix(c.Request().URL.String(), "/pp/v1/apps/") {
				return h(c)
			}

			errMsg := "Failed to get stored XSRF token from user session"
			token, err := p.GetSessionStringValue(c, XSRFTokenSessionName)
			if err == nil {
				// Check the token against the header
				requestToken := c.Request().Header.Get(XSRFTokenHeader)
				if len(requestToken) > 0 {
					if compareTokens(requestToken, token) {
						return h(c)
					}
					errMsg = "Supplied XSRF Token does not match"
				} else {
					errMsg = "XSRF Token was not supplied in the header"
				}
			}
			return api.NewHTTPShadowError(
				http.StatusUnauthorized,
				"XSRF Token could not be found or does not match",
				"XSRF Token error: %s", errMsg,
			)
		}
	}
}

func compareTokens(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// hasDotDotSegment is true when any path segment is "..", including a
// trailing one
func hasDotDotSegment(requestPath string) bool {
	return slices.Contains(strings.Split(requestPath, "/"), "..")
}

// This middleware is not required if Echo is upgraded to v3
func (p *portalProxy) urlCheckMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		slog.Debug("urlCheckMiddleware")
		requestPath := c.Request().URL.Path
		if hasDotDotSegment(requestPath) {
			err := "Invalid path"
			return api.NewHTTPShadowError(
				http.StatusBadRequest,
				err,
				"%s", err,
			)
		}
		return h(c)
	}
}

// immutableAssetPath matches the content-hashed files the Angular build
// emits: root bundles (main|styles|polyfills|chunk|worker)-<8 char hash>
// .js/.css and media/<name>-<8 char hash>.<ext>. A content change
// produces a new filename, so these are immutable by construction and
// safe to cache forever. Everything else — index.html (the pointer to
// the hashed bundles), assets/, the plugin trees, Monaco's unversioned
// files — keeps the conservative no-cache default: broader caching
// historically caused cached-data bleed, so the allowlist stays
// filename-shaped and default-deny (#5562).
var immutableAssetPath = regexp.MustCompile(`(?:^|/)(?:(?:main|styles|polyfills|chunk|worker)-[A-Za-z0-9_-]{8}\.(?:js|css)|media/[A-Za-z0-9._-]+-[A-Z0-9]{8}\.[a-z0-9]+)$`)

func (p *portalProxy) setStaticCacheContentMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		if immutableAssetPath.MatchString(c.Request().URL.Path) {
			c.Response().Header().Set("cache-control", "public, max-age=31536000, immutable")
		} else {
			c.Response().Header().Set("cache-control", "no-cache")
			c.Response().Header().Set("pragma", "no-cache")
		}
		return h(c)
	}
}

func (p *portalProxy) setSecureCacheContentMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		c.Response().Header().Set("cache-control", "no-store")
		c.Response().Header().Set("pragma", "no-cache")
		return h(c)
	}
}

func (p *portalProxy) adminMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		// if user is an admin, passthrough request

		// get the user guid
		userID, err := p.GetSessionValue(c, "user_id")
		if err == nil {
			// check their admin status in UAA
			u, err := p.StratosAuthService.GetUser(userID.(string))
			if err != nil {
				return c.NoContent(http.StatusUnauthorized)
			}

			if u.Admin {
				return h(c)
			}
		}

		return handleSessionError(p.Config, c, errors.New("Unauthorized"), false, "You must be a Stratos admin to access this API")
	}
}

// endpointAdminMiddleware - lets a Stratos admin, or a user who holds the
// stratos.endpointadmin scope, through
func (p *portalProxy) endpointAdminMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		slog.Debug("endpointAdminMiddleware")

		userID, err := p.GetSessionValue(c, "user_id")
		if err != nil {
			return c.NoContent(http.StatusUnauthorized)
		}

		u, err := p.StratosAuthService.GetUser(userID.(string))
		if err != nil {
			return c.NoContent(http.StatusUnauthorized)
		}

		endpointAdmin := slices.Contains(u.Scopes, "stratos.endpointadmin")

		if !endpointAdmin && !u.Admin {
			return handleSessionError(p.Config, c, errors.New("Unauthorized"), false, "You must be a Stratos admin or endpointAdmin to access this API")
		}

		return h(c)
	}
}

// endpointUpdateDeleteMiddleware - checks if user has necessary permissions to modify endpoint
func (p *portalProxy) endpointUpdateDeleteMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		slog.Debug("endpointUpdateDeleteMiddleware")
		userID, err := p.GetSessionValue(c, "user_id")
		if err != nil {
			return c.NoContent(http.StatusUnauthorized)
		}

		u, err := p.StratosAuthService.GetUser(userID.(string))
		if err != nil {
			return c.NoContent(http.StatusUnauthorized)
		}

		endpointID := c.Param("id")

		cnsiRecord, err := p.GetCNSIRecord(endpointID)
		if err != nil {
			return c.NoContent(http.StatusUnauthorized)
		}

		// endpoint created by admin when no id is saved
		adminEndpoint := len(cnsiRecord.Creator) == 0

		if adminEndpoint && !u.Admin {
			return handleSessionError(p.Config, c, errors.New("Unauthorized"), false, "You must be Stratos admin to modify this endpoint.")
		}

		if !adminEndpoint && !u.Admin && cnsiRecord.Creator != userID.(string) {
			return handleSessionError(p.Config, c, errors.New("Unauthorized"), false, "EndpointAdmins are not allowed to modify endpoints created by other endpointAdmins.")
		}

		return h(c)
	}
}

func errorLoggingMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		slog.Debug("errorLoggingMiddleware")
		err := h(c)
		if shadowError, ok := err.(api.ErrHTTPShadow); ok {
			if len(shadowError.LogMessage) > 0 {
				slog.Error(shadowError.LogMessage, "path", c.Request().URL.Path, "status", shadowError.HTTPError.Code)
			}
			return shadowError.HTTPError
		} else if jetstreamError, ok := err.(api.JetstreamError); ok {
			return jetstreamError.HTTPErrorInContext(c)
		}

		return err
	}
}

func bindToEnv(f func(echo.HandlerFunc, *env.VarSet) echo.HandlerFunc, e *env.VarSet) func(echo.HandlerFunc) echo.HandlerFunc {
	return func(h echo.HandlerFunc) echo.HandlerFunc {
		return f(h, e)
	}
}

func retryAfterUpgradeMiddleware(h echo.HandlerFunc, env *env.VarSet) echo.HandlerFunc {

	upgradeVolume, noUpgradeVolumeOK := env.Lookup(UpgradeVolume)
	upgradeLockFile, noUpgradeLockFileNameOK := env.Lookup(UpgradeLockFileName)

	// If any of those properties are not set, disable upgrade middleware
	if !noUpgradeVolumeOK || !noUpgradeLockFileNameOK {
		return func(c *echo.Context) error {
			return h(c)
		}
	}

	return func(c *echo.Context) error {
		if _, err := os.Stat(fmt.Sprintf("/%s/%s", upgradeVolume, upgradeLockFile)); err == nil {
			c.Response().Header().Add("Retry-After", "10")
			return c.NoContent(http.StatusServiceUnavailable)
		}

		return h(c)
	}
}

func getAPIKeyFromHeader(c *echo.Context) (string, error) {
	header := c.Request().Header.Get(APIKeyHeader)

	l := len(APIKeyAuthScheme)
	if len(header) > l+1 && header[:l] == APIKeyAuthScheme {
		return header[l+1:], nil
	}

	return "", errors.New("no API key in the header")
}

// apiKeyExpired reports whether the key's expiry has been reached; the expiry
// instant itself counts as expired. A nil expiry never expires.
func apiKeyExpired(k *api.APIKey, now time.Time) bool {
	return k.ExpiresAt != nil && !now.Before(*k.ExpiresAt)
}

// apiKeyOwnerVerifier is implemented by the auth services that can say
// whether the owner of an API key may still act.
type apiKeyOwnerVerifier interface {
	VerifyAPIKeyOwner(userGUID string) error
}

func (p *portalProxy) apiKeyMiddleware(h echo.HandlerFunc) echo.HandlerFunc {
	return func(c *echo.Context) error {
		slog.Debug("apiKeyMiddleware")

		// skipping thise middleware if API keys are disabled
		if p.Config.APIKeysEnabled == config.APIKeysConfigEnum.Disabled {
			slog.Debug("apiKeyMiddleware: API keys are disabled, skipping")
			return h(c)
		}

		apiKeySecret, err := getAPIKeyFromHeader(c)
		if err != nil {
			slog.Debug("apiKeyMiddleware: no API key on the request", "error", err)
			return h(c)
		}

		apiKey, err := p.APIKeysRepository.GetAPIKeyBySecret(apiKeySecret)
		if err != nil {
			switch err {
			case sql.ErrNoRows:
				slog.Debug("apiKeyMiddleware: invalid API key supplied")
			default:
				slog.Error("apiKeyMiddleware: could not look up the API key", "error", err)
			}

			return h(c)
		}

		if apiKeyExpired(apiKey, time.Now()) {
			slog.Info("apiKeyMiddleware: API key has expired", "user", apiKey.UserGUID, "key", apiKey.GUID)
			if err := p.APIKeysRepository.UpdateAPIKeyLastUsed(apiKey.GUID, true); err != nil {
				slog.Error("apiKeyMiddleware: could not record the refused use",
					"user", apiKey.UserGUID, "key", apiKey.GUID, "error", err)
			}
			return api.NewHTTPShadowError(http.StatusUnauthorized,
				"API key expired on "+apiKey.ExpiresAt.UTC().Format(time.RFC3339), "API key %s expired", apiKey.GUID)
		}

		// The key is only as good as its owner: in every mode the owner must
		// still exist and, with UAA, still be able to refresh their token.
		// The refresh also brings the owner's current scopes into the
		// admin check below.
		if verifier, ok := p.StratosAuthService.(apiKeyOwnerVerifier); ok {
			if err := verifier.VerifyAPIKeyOwner(apiKey.UserGUID); err != nil {
				slog.Warn("apiKeyMiddleware: the key's owner could not be verified, refusing the key",
					"user", apiKey.UserGUID, "key", apiKey.GUID, "error", err)
				return h(c)
			}
		}

		// checking if user is an admin if API keys are enabled for admins only
		if p.Config.APIKeysEnabled == config.APIKeysConfigEnum.AdminOnly {
			user, err := p.StratosAuthService.GetUser(apiKey.UserGUID)
			if err != nil {
				slog.Error("apiKeyMiddleware: could not load the API key's user",
					"user", apiKey.UserGUID, "key", apiKey.GUID, "error", err)
				return h(c)
			}

			if !user.Admin {
				slog.Debug("apiKeyMiddleware: user is not an admin, skipping", "user", apiKey.UserGUID)
				return h(c)
			}
		}

		c.Set(APIKeySkipperContextKey, true)
		c.Set("user_id", apiKey.UserGUID)

		// Some handlers read the user from the session rather than the
		// context. Give them a session that exists for this request only: the
		// key's identity is never saved, so no cookie is issued and nothing
		// outlives the key.
		session, err := p.NewSession(c)
		if err != nil {
			slog.Error("apiKeyMiddleware: could not create the request session",
				"user", apiKey.UserGUID, "key", apiKey.GUID, "error", err)
		} else {
			session.Values["user_id"] = apiKey.UserGUID
			c.Set(jetStreamSessionContextKey, session)
		}

		err = p.APIKeysRepository.UpdateAPIKeyLastUsed(apiKey.GUID, false)
		if err != nil {
			slog.Error("apiKeyMiddleware: could not update the API key's last-used time",
				"user", apiKey.UserGUID, "key", apiKey.GUID, "error", err)
		}

		return h(c)
	}
}

func (p *portalProxy) apiKeySkipper(c *echo.Context) bool {
	return c.Get(APIKeySkipperContextKey) != nil && c.Get(APIKeySkipperContextKey).(bool)
}
