package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/gorilla/sessions"
	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
)

const (

	// XSRFTokenHeader - XSRF Token Header name
	XSRFTokenHeader = "X-Xsrf-Token"
	// XSRFTokenSessionName - XSRF Token Session name
	XSRFTokenSessionName = "xsrf_token"

	// SessionExpiresOnHeader Custom header for communicating the session expiry time to clients
	sessionExpiresOnHeader = "X-Cap-Session-Expires-On"
	// ClientRequestDateHeader Custom header for getting date form client
	clientRequestDateHeader = "X-Cap-Request-Date"
	// Default cookie name/cookie name prefix
	jetstreamSessionName              = "console-session"
	jetStreamSessionContextKey        = "jetstream-session"
	jetStreamSessionContextUpdatedKey = "jetstream-session-updated"

	// Header to communicate whether SSO Login is enabled and if so, any configured options
	stratosSSOHeader = "x-stratos-sso-login"
)

// SessionValueNotFound - Error returned when a requested key was not found in the session
type SessionValueNotFound struct {
	msg string
}

// SessionInfoEnvelope -- contains response status, data and/or errors
type SessionInfoEnvelope struct {
	Status string    `json:"status"`
	Error  string    `json:"error"`
	Data   *api.Info `json:"data"`
}

// AuthTokenEnvelope -- contains response status, data and/or errors for the UAA token retrieval endpoint
type AuthTokenEnvelope struct {
	Status string           `json:"status"`
	Error  string           `json:"error"`
	Data   *api.TokenRecord `json:"data"`
}

func (e *SessionValueNotFound) Error() string {
	return fmt.Sprintf("Session value not found %s", e.msg)
}

func (p *portalProxy) NewSession(c *echo.Context) (*sessions.Session, error) {
	req := c.Request()
	return p.SessionStore.New(req, p.SessionCookieName)
}

func (p *portalProxy) GetSession(c *echo.Context) (*sessions.Session, error) {
	slog.Debug("getSession")
	req := c.Request()
	// If we have already got the session, it will be available on the echo Context
	session := c.Get(jetStreamSessionContextKey)
	if session != nil {
		if sess, ok := session.(*sessions.Session); ok {
			return sess, nil
		}
	}

	s, err := p.SessionStore.Get(req, p.SessionCookieName)
	if err == nil {
		c.Set(jetStreamSessionContextKey, s)
	}
	return s, err
}

func (p *portalProxy) GetSessionValue(c *echo.Context, key string) (interface{}, error) {
	slog.Debug("getSessionValue", "key", key)
	session, err := p.GetSession(c)
	if err != nil {
		return nil, err
	}

	// transfering this session value to *echo.Context to keep our API surface
	// low inside our handlers. This allows us to rip out gorilla handlers later
	if intf, ok := session.Values[key]; ok {
		return intf, nil
	}

	return nil, &SessionValueNotFound{key}
}

func (p *portalProxy) GetSessionInt64Value(c *echo.Context, key string) (int64, error) {
	slog.Debug("GetSessionInt64Value", "key", key)
	intf, err := p.GetSessionValue(c, key)
	if err != nil {
		return 0, err
	}

	return intf.(int64), nil
}

func (p *portalProxy) GetSessionStringValue(c *echo.Context, key string) (string, error) {
	slog.Debug("GetSessionStringValue", "key", key)
	intf, err := p.GetSessionValue(c, key)
	if err != nil {
		return "", err
	}

	return intf.(string), nil
}

func (p *portalProxy) SaveSession(c *echo.Context, session *sessions.Session) error {
	slog.Debug("SaveSession")
	// Update the cached session and mark that it has been updated

	// We're not calling the real session save, so we need to set the session expiry ourselves
	expiresOn := time.Now().Add(time.Second * time.Duration(session.Options.MaxAge))
	session.Values["expires_on"] = expiresOn

	// If this is the first time we have updated the session, register the session writer hook
	if c.Get(jetStreamSessionContextUpdatedKey) == nil {
		response, err := echo.UnwrapResponse(c.Response())
		if err != nil {
			return err
		}
		response.Before(p.writeSessionHook(c))
	}

	c.Set(jetStreamSessionContextKey, session)
	c.Set(jetStreamSessionContextUpdatedKey, true)
	return nil
}

// Save and write the session cookie if needed
// This is called only once per request to avoid duplication
func (p *portalProxy) writeSessionHook(c *echo.Context) func() {
	return func() {
		// Has the session been modified and need saving?
		sessionModifed := c.Get(jetStreamSessionContextUpdatedKey)
		sessionIntf := c.Get(jetStreamSessionContextKey)
		if sessionModifed != nil && sessionIntf != nil {
			if session, ok := sessionIntf.(*sessions.Session); ok {
				err := p.SessionStore.Save(c.Request(), c.Response(), session)
				if err != nil {
					slog.Error("Failed to save the session", "error", err)
				}
			}
		}
	}
}

func (p *portalProxy) setSessionValues(c *echo.Context, values map[string]interface{}) error {
	slog.Debug("setSessionValues")
	session, err := p.GetSession(c)
	if err != nil {
		slog.Debug("No session - can not set session values", "error", err)
		return err
	}

	for k, v := range values {
		session.Values[k] = v
	}

	return p.SaveSession(c, session)
}

// setLoginSession stores a successful login's values in a new session. The
// session the request arrived with is never signed in, so a cookie held
// before the login does not share it. Clearing the Cookie header alone is
// not enough: middleware may already have loaded that session onto the
// context (the Cloud Foundry hosting plugin does, on every request). The
// session left behind expires through the store's cleanup.
func (p *portalProxy) setLoginSession(c *echo.Context, values map[string]interface{}) error {
	req := c.Request()
	req.Header.Set("Cookie", "")
	session, err := p.SessionStore.New(req, p.SessionCookieName)
	if err != nil {
		return err
	}
	c.Set(jetStreamSessionContextKey, session)

	// Note when the user signed in, so the session can be ended later.
	signedIn := make(map[string]interface{}, len(values)+1)
	for k, v := range values {
		signedIn[k] = v
	}
	signedIn[sessionIssuedAtKey] = time.Now().UnixMilli()
	return p.setSessionValues(c, signedIn)
}

func (p *portalProxy) unsetSessionValue(c *echo.Context, sessionKey string) error {
	slog.Debug("unsetSessionValues", "key", sessionKey)
	session, err := p.GetSession(c)
	if err != nil {
		return err
	}

	delete(session.Values, sessionKey)

	return p.SaveSession(c, session)
}

func (p *portalProxy) clearSession(c *echo.Context) error {
	slog.Debug("clearSession")
	session, err := p.GetSession(c)
	if err != nil {
		return err
	}

	session.Options.MaxAge = -1

	return p.SaveSession(c, session)
}

func (p *portalProxy) removeEmptyCookie(c *echo.Context) {
	req := c.Request()
	originalCookie := req.Header.Get("Cookie")
	cleanCookie := p.EmptyCookieMatcher.ReplaceAllLiteralString(originalCookie, "")
	req.Header.Set("Cookie", cleanCookie)
}

func (p *portalProxy) handleSessionExpiryHeader(c *echo.Context) error {

	// Explicitly tell the client when this session will expire. This is needed because browsers actively hide
	// the Set-Cookie header and session cookie expires_on from client side javascript
	expOn, err := p.GetSessionValue(c, "expires_on")
	if err != nil {
		msg := "Could not get session expiry"
		slog.Error(msg, "error", err)
		return echo.NewHTTPError(http.StatusInternalServerError, msg)
	}
	c.Response().Header().Set(sessionExpiresOnHeader, strconv.FormatInt(expOn.(time.Time).Unix(), 10))

	expiry := expOn.(time.Time)
	expiryDuration := time.Until(expiry)

	// Subtract time now to get the duration add this to the time provided by the client
	clientDate := c.Request().Header.Get(clientRequestDateHeader)
	if len(clientDate) > 0 {
		clientDateInt, err := strconv.ParseInt(clientDate, 10, 64)
		if err == nil {
			clientDateInt += int64(expiryDuration.Seconds())
			c.Response().Header().Set(sessionExpiresOnHeader, strconv.FormatInt(clientDateInt, 10))
		}
	}

	return nil
}

// Create a token for XSRF if needed, store it in the session and add the response header for the front-end to pick up
func (p *portalProxy) ensureXSRFToken(c *echo.Context) {
	token, err := p.GetSessionStringValue(c, XSRFTokenSessionName)
	if err != nil || len(token) == 0 {
		// Need a new token
		tokenBytes, err := crypto.GenerateRandomBytes(32)
		if err == nil {
			token = base64.StdEncoding.EncodeToString(tokenBytes)
		} else {
			token = ""
		}
		sessionValues := make(map[string]interface{})
		sessionValues[XSRFTokenSessionName] = token
		if err := p.setSessionValues(c, sessionValues); err != nil {
			slog.Warn("unable to save the XSRF token to the session", "error", err)
		}
	}

	if len(token) > 0 {
		c.Response().Header().Set(XSRFTokenHeader, token)
	}
}

func (p *portalProxy) verifySession(c *echo.Context) error {
	slog.Debug("verifySession")

	p.StratosAuthService.BeforeVerifySession(c)

	collectErrors := func(p *portalProxy, c *echo.Context) (*api.Info, error) {
		sessionExpireTime, err := p.GetSessionInt64Value(c, "exp")
		if err != nil {
			return nil, errors.New("could not find session date")
		}

		sessionUser, err := p.GetSessionStringValue(c, "user_id")
		if err != nil {
			return nil, errors.New("could not find user_id in Session")
		}

		if err = p.checkSessionStillValid(c); err != nil {
			return nil, errors.New("could not verify user")
		}

		err = p.StratosAuthService.VerifySession(c, sessionUser, sessionExpireTime)
		if err != nil {
			return nil, errors.New("could not verify user")
		}

		// Still need to extend the expires_on of the Session (set session will save session, in save we update `expires_on`)
		if err = p.setSessionValues(c, nil); err != nil {
			return nil, err
		}

		if err = p.handleSessionExpiryHeader(c); err != nil {
			return nil, err
		}

		info, err := p.getInfo(c)
		if err != nil {
			return nil, err
		}

		// Add XSRF Token
		p.ensureXSRFToken(c)

		return info, err
	}

	info, sessionVerifyErr := collectErrors(p, c)
	if sessionVerifyErr != nil {
		p.clearSessionCookie(c, true)

		// Add header so front-end knows SSO login is enabled
		if p.Config.SSOLogin {
			// A non-empty SSO Header means SSO is enabled
			// Use the string "enabled" or send the options string if we have one
			options := "enabled"
			if len(p.Config.SSOOptions) > 0 {
				options = p.Config.SSOOptions
			}
			c.Response().Header().Set(stratosSSOHeader, options)
		}

		return c.JSON(
			http.StatusOK,
			SessionInfoEnvelope{
				Status: "error",
				Error:  sessionVerifyErr.Error(),
			},
		)
	}

	return c.JSON(
		http.StatusOK,
		SessionInfoEnvelope{
			Status: "ok",
			Data:   info,
		},
	)
}

func (p *portalProxy) retrieveToken(c *echo.Context) error {
	slog.Debug("retrieveToken")

	p.StratosAuthService.BeforeVerifySession(c)

	sessionExpireTime, err := p.GetSessionInt64Value(c, "exp")
	if err != nil {
		return c.JSON(
			http.StatusOK,
			AuthTokenEnvelope{
				Status: "error",
				Error:  err.Error(),
			},
		)
	}

	sessionUser, err := p.GetSessionStringValue(c, "user_id")
	if err != nil {
		return c.JSON(
			http.StatusOK,
			AuthTokenEnvelope{
				Status: "error",
				Error:  err.Error(),
			},
		)
	}

	if err = p.checkSessionStillValid(c); err == nil {
		err = p.StratosAuthService.VerifySession(c, sessionUser, sessionExpireTime)
	}
	if err != nil {
		return c.JSON(
			http.StatusOK,
			AuthTokenEnvelope{
				Status: "error",
				Error:  err.Error(),
			},
		)
	}

	record, err := p.GetUAATokenRecord(sessionUser)
	if err != nil {
		return c.JSON(
			http.StatusOK,
			AuthTokenEnvelope{
				Status: "error",
				Error:  err.Error(),
			},
		)
	}

	return c.JSON(
		http.StatusOK,
		AuthTokenEnvelope{
			Status: "ok",
			Data:   &record,
		},
	)
}
