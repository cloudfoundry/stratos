package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/stringutils"
)

// uaaLoginRefusedMessage is what a caller is told when UAA refuses a login. It
// is the text the login page already recognises as a wrong user or password.
const uaaLoginRefusedMessage = "Bad credentials"

// UAAAdminIdentifier - The identifier that UAA uses to convey administrative level perms
const UAAAdminIdentifier = "stratos.admin"

// More fields will be moved into here as global portalProxy struct is phased out
type uaaAuth struct {
	databaseConnectionPool *sql.DB
	p                      *portalProxy
}

func (a *uaaAuth) ShowConfig(config *api.ConsoleConfig) {
	// Deliberately still formatted: this is an aligned startup banner an
	// operator reads, not a record anything queries.
	slog.Info(fmt.Sprintf("... UAA Endpoint            : %s", config.UAAEndpoint))
	slog.Info(fmt.Sprintf("... Authorization Endpoint  : %s", config.AuthorizationEndpoint))
	slog.Info(fmt.Sprintf("... Console Client          : %s", config.ConsoleClient))
	slog.Info(fmt.Sprintf("... Admin Scope             : %s", config.ConsoleAdminScope))
	slog.Info(fmt.Sprintf("... Use SSO Login           : %t", config.UseSSO))
}

// Login provides UAA-auth specific Stratos login
func (a *uaaAuth) Login(c *echo.Context) error {
	slog.Debug("UAA Login")
	//This check will remain in until auth is factored down into its own package
	if api.AuthEndpointTypes[a.p.Config.ConsoleConfig.AuthEndpointType] != api.Remote {
		err := api.NewHTTPShadowError(
			http.StatusNotFound,
			"UAA Login is not enabled",
			"UAA Login is not enabled")
		return err
	}

	resp, err := a.p.loginToUAA(c)
	if err != nil {
		return err
	}

	jsonString, err := json.Marshal(resp)
	if err != nil {
		return err
	}

	// Add XSRF Token
	a.p.ensureXSRFToken(c)

	c.Response().Header().Set("Content-Type", "application/json")
	_, err = c.Response().Write(jsonString)

	return err
}

// Logout provides UAA-auth specific Stratos login
func (a *uaaAuth) Logout(c *echo.Context) error {
	return a.logout(c)
}

// GetUsername gets the user name for the specified UAA user
func (a *uaaAuth) GetUsername(userid string) (string, error) {
	tr, err := a.p.GetUAATokenRecord(userid)
	if err != nil {
		return "", err
	}
	u, userTokenErr := a.p.GetUserTokenInfo(tr.AuthToken)
	if userTokenErr != nil {
		return "", userTokenErr
	}
	return u.UserName, nil
}

// GetUser gets the user guid for the specified UAA user
func (a *uaaAuth) GetUser(userGUID string) (*api.ConnectedUser, error) {
	slog.Debug("GetUser", "user", userGUID)

	// get the uaa token record
	uaaTokenRecord, err := a.p.GetUAATokenRecord(userGUID)
	if err != nil {
		msg := "unable to retrieve UAA token record"
		slog.Error(msg, "user", userGUID, "error", err)
		return nil, fmt.Errorf("%s", msg)
	}

	// get the scope out of the JWT token data
	userTokenInfo, err := a.p.GetUserTokenInfo(uaaTokenRecord.AuthToken)
	if err != nil {
		const msg = "unable to find scope information in the UAA Auth Token"
		slog.Error(msg, "user", userGUID, "error", err)
		return nil, fmt.Errorf("%s: %w", msg, err)
	}

	// is the user a UAA admin?
	uaaAdmin := api.IsConsoleAdmin(userTokenInfo.Scope, a.p.Config.ConsoleConfig.ConsoleAdminScope)

	// add the uaa entry to the output
	uaaEntry := &api.ConnectedUser{
		GUID:   userGUID,
		Name:   userTokenInfo.UserName,
		Admin:  uaaAdmin,
		Scopes: userTokenInfo.Scope,
	}

	return uaaEntry, nil

}

// VerifyAPIKeyOwner checks that the user who owns an API key can still get a
// valid UAA token: a token past its expiry is refreshed, and a failed refresh
// (the user was deleted or disabled, or the refresh token ran out) fails the
// check.
func (a *uaaAuth) VerifyAPIKeyOwner(userGUID string) error {
	tr, err := a.p.GetUAATokenRecord(userGUID)
	if err != nil {
		return err
	}
	info, err := a.p.GetUserTokenInfo(tr.AuthToken)
	if err != nil {
		return err
	}
	if time.Now().Before(time.Unix(info.TokenExpiry, 0)) {
		return nil
	}
	_, err = a.p.RefreshUAAToken(userGUID)
	return err
}

func (a *uaaAuth) BeforeVerifySession(c *echo.Context) {}

// VerifySession verifies the session the specified UAA user and refreshes the token if necessary
func (a *uaaAuth) VerifySession(c *echo.Context, sessionUser string, sessionExpireTime int64) error {

	tr, err := a.p.GetUAATokenRecord(sessionUser)

	if err != nil {
		msg := fmt.Sprintf("Unable to find UAA Token: %s", err)
		slog.Error("unable to find the UAA token", "user", sessionUser, "error", err)
		return echo.NewHTTPError(http.StatusForbidden, msg)
	}

	// Check if UAA token has expired
	if time.Now().After(time.Unix(sessionExpireTime, 0)) {

		// UAA Token has expired, refresh the token, if that fails, fail the request
		uaaRes, tokenErr := a.p.getUAATokenWithRefreshToken(a.p.Config.ConsoleConfig.SkipSSLValidation, "", tr.RefreshToken, a.p.Config.ConsoleConfig.ConsoleClient, a.p.Config.ConsoleConfig.ConsoleClientSecret, a.p.getUAAIdentityEndpoint(), "")
		if tokenErr != nil {
			msg := "Could not refresh UAA token"
			slog.Error(msg, "user", sessionUser, "error", tokenErr)
			return echo.NewHTTPError(http.StatusForbidden, msg)
		}

		u, userTokenErr := a.p.verifyUAAToken(uaaRes.AccessToken, a.p.consoleUAAKeySource())
		if userTokenErr != nil {
			return userTokenErr
		}

		if _, err = a.p.saveAuthToken(*u, uaaRes.AccessToken, uaaRes.RefreshToken); err != nil {
			return err
		}
		sessionValues := make(map[string]interface{})
		sessionValues["user_id"] = u.UserGUID
		sessionValues["exp"] = u.TokenExpiry

		if err = a.p.setSessionValues(c, sessionValues); err != nil {
			return err
		}
	}

	return nil
}

// logout performs the underlying logout from the UAA endpoint
func (a *uaaAuth) logout(c *echo.Context) error {
	slog.Debug("logout")

	a.p.removeEmptyCookie(c)

	// Remove the XSRF Token from the session
	if err := a.p.unsetSessionValue(c, XSRFTokenSessionName); err != nil {
		slog.Warn("unable to remove the XSRF token from the session", "error", err)
	}

	err := a.p.clearSession(c)
	if err != nil {
		slog.Error("unable to clear the session", "error", err)
	}

	// Send JSON document
	resp := &LogoutResponse{
		IsSSO: a.p.Config.SSOLogin,
	}

	return c.JSON(http.StatusOK, resp)
}

// loginToUAA performs the underlying login to the UAA endpoint
func (p *portalProxy) loginToUAA(c *echo.Context) (*api.LoginRes, error) {
	slog.Debug("loginToUAA")
	uaaRes, u, err := p.login(c, p.Config.ConsoleConfig.SkipSSLValidation, "", p.Config.ConsoleConfig.ConsoleClient, p.Config.ConsoleConfig.ConsoleClientSecret, p.getUAAIdentityEndpoint())
	var resp *api.LoginRes
	if err != nil {
		// Check the Error
		errMessage := "Access Denied"
		if httpError, ok := err.(api.ErrHTTPRequest); ok {
			// Try and parse the Response into UAA error structure
			// UAA's own description can say why an account is locked or
			// unverified. Keep it in the log; the caller gets one fixed
			// message for a refused login.
			authError := &api.UAAErrorResponse{}
			if err := json.Unmarshal([]byte(httpError.Response), authError); err == nil {
				slog.Info("UAA refused the login", "status", httpError.Status, "description", authError.ErrorDescription)
			}
			if httpError.Status == http.StatusBadRequest || httpError.Status == http.StatusUnauthorized {
				errMessage = uaaLoginRefusedMessage
			}
		}

		err = api.NewHTTPShadowError(
			http.StatusUnauthorized,
			errMessage,
			"UAA Login failed: %s: %v", errMessage, err)

	} else { //Login succes

		sessionValues := make(map[string]interface{})
		sessionValues["user_id"] = u.UserGUID
		sessionValues["exp"] = u.TokenExpiry

		if err = p.setLoginSession(c, sessionValues); err != nil {
			return nil, err
		}

		err = p.handleSessionExpiryHeader(c)
		if err != nil {
			return nil, err
		}

		_, err = p.saveAuthToken(*u, uaaRes.AccessToken, uaaRes.RefreshToken)
		if err != nil {
			return nil, err
		}

		// The session is set: a failed hook (such as auto-connecting the
		// auto-registered endpoint) does not fail the login.
		if hookErr := p.ExecuteLoginHooks(c); hookErr != nil {
			slog.Warn("login hooks failed", "error", hookErr)
		}

		uaaAdmin := api.IsConsoleAdmin(api.SplitScopeList(uaaRes.Scope), p.Config.ConsoleConfig.ConsoleAdminScope)
		resp = &api.LoginRes{
			Account:     u.UserName,
			TokenExpiry: u.TokenExpiry,
			APIEndpoint: nil,
			Admin:       uaaAdmin,
		}
	}
	return resp, err
}

// consoleUAAKeySource is where the signing keys of the console's own UAA are
// read, with the same TLS settings as the token requests to it.
func (p *portalProxy) consoleUAAKeySource() uaaKeySource {
	return uaaKeySource{
		tokenEndpoint: p.getUAAIdentityEndpoint(),
		skipSSL:       p.Config.ConsoleConfig.SkipSSLValidation,
		client:        p.Config.ConsoleConfig.ConsoleClient,
		secret:        p.Config.ConsoleConfig.ConsoleClientSecret,
	}
}

// getUAAIdentityEndpoint gets the token endpoint for the UAA
func (p *portalProxy) getUAAIdentityEndpoint() string {
	slog.Debug("getUAAIdentityEndpoint")
	return fmt.Sprintf("%s/oauth/token", p.Config.ConsoleConfig.UAAEndpoint)
}

// saveAuthToken stores the UAA token for a given user
func (p *portalProxy) saveAuthToken(u api.JWTUserTokenInfo, authTok string, refreshTok string) (api.TokenRecord, error) {
	slog.Debug("saveAuthToken", "user", u.UserGUID)

	key := u.UserGUID
	tokenRecord := api.TokenRecord{
		AuthToken:    authTok,
		RefreshToken: refreshTok,
		TokenExpiry:  u.TokenExpiry,
		AuthType:     api.AuthTypeOAuth2,
	}

	err := p.setUAATokenRecord(key, tokenRecord)
	if err != nil {
		return tokenRecord, err
	}

	return tokenRecord, nil
}

// setUAATokenRecord saves the uaa token for the given user, to our store
func (p *portalProxy) setUAATokenRecord(key string, t api.TokenRecord) error {
	slog.Debug("setUAATokenRecord", "user", key)

	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		return fmt.Errorf("database error getting repo for UAA token: %v", err)
	}

	err = tokenRepo.SaveAuthToken(key, t, p.Config.EncryptionKeyInBytes)
	if err != nil {
		return fmt.Errorf("database error saving UAA token: %v", err)
	}

	return nil
}

// RefreshUAALogin refreshes the UAA login and optionally stores the new token
func (p *portalProxy) RefreshUAALogin(username, password string, store bool) error {
	slog.Debug("RefreshUAALogin", "username", username)
	uaaRes, err := p.getUAATokenWithCreds(p.Config.ConsoleConfig.SkipSSLValidation, "", username, password, p.Config.ConsoleConfig.ConsoleClient, p.Config.ConsoleConfig.ConsoleClientSecret, p.getUAAIdentityEndpoint())
	if err != nil {
		return err
	}

	u, err := p.verifyUAAToken(uaaRes.AccessToken, p.consoleUAAKeySource())
	if err != nil {
		return err
	}

	if store {
		_, err = p.saveAuthToken(*u, uaaRes.AccessToken, uaaRes.RefreshToken)
		if err != nil {
			return err
		}
	}

	return nil
}

// getUAATokenWithAuthorizationCode
func (p *portalProxy) getUAATokenWithAuthorizationCode(skipSSLValidation bool, caCert string, code, client, clientSecret, authEndpoint string, state string, cnsiGUID string) (*api.UAAResponse, error) {
	slog.Debug("getUAATokenWithAuthorizationCode")

	body := url.Values{}
	body.Set("grant_type", "authorization_code")
	body.Set("code", code)
	body.Set("client_id", client)
	body.Set("client_secret", clientSecret)
	body.Set("redirect_uri", getSSORedirectURI(state, state, cnsiGUID))

	return p.getUAAToken(body, skipSSLValidation, caCert, client, clientSecret, authEndpoint)
}

// getUAATokenWithCreds
func (p *portalProxy) getUAATokenWithCreds(skipSSLValidation bool, caCert string, username, password, client, clientSecret, authEndpoint string) (*api.UAAResponse, error) {
	slog.Debug("getUAATokenWithCreds")

	body := url.Values{}
	body.Set("grant_type", "password")
	body.Set("username", username)
	body.Set("password", password)
	body.Set("response_type", "token")

	return p.getUAAToken(body, skipSSLValidation, caCert, client, clientSecret, authEndpoint)
}

// getUAATokenWithRefreshToken
func (p *portalProxy) getUAATokenWithRefreshToken(skipSSLValidation bool, caCert string, refreshToken, client, clientSecret, authEndpoint string, scopes string) (*api.UAAResponse, error) {
	return p.getUAATokenWithRefreshTokenFrom(skipSSLValidation, caCert, refreshToken, client, clientSecret, authEndpoint, scopes, false)
}

func (p *portalProxy) getUAATokenWithRefreshTokenFrom(skipSSLValidation bool, caCert string, refreshToken, client, clientSecret, authEndpoint string, scopes string, guarded bool) (*api.UAAResponse, error) {
	slog.Debug("getUAATokenWithRefreshToken")

	body := url.Values{}
	body.Set("grant_type", "refresh_token")
	body.Set("refresh_token", refreshToken)
	body.Set("response_type", "token")

	if len(scopes) > 0 {
		body.Set("scope", scopes)
	}

	return p.getUAATokenFrom(body, skipSSLValidation, caCert, client, clientSecret, authEndpoint, guarded)
}

// tokenEndpointPattern constrains a UAA/OIDC token endpoint to an absolute
// http(s) URL with a plain host[:port] and a plain path. User info, query and
// fragment are all excluded: a token POST needs none of them, and each is a
// way to steer the request somewhere other than the host the operator thinks
// they configured.
var tokenEndpointPattern = regexp.MustCompile(
	`^https?://(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?(?:/[A-Za-z0-9._~%-]*)*$`)

// getUAAToken
func (p *portalProxy) getUAAToken(body url.Values, skipSSLValidation bool, caCert string, client, clientSecret, authEndpoint string) (*api.UAAResponse, error) {
	return p.getUAATokenFrom(body, skipSSLValidation, caCert, client, clientSecret, authEndpoint, false)
}

// getUAATokenFrom is getUAAToken with the choice of a client that refuses
// loopback and link-local addresses, for token endpoints a user supplied.
func (p *portalProxy) getUAATokenFrom(body url.Values, skipSSLValidation bool, caCert string, client, clientSecret, authEndpoint string, guarded bool) (*api.UAAResponse, error) {
	slog.Debug("getUAAToken", "authEndpoint", authEndpoint)

	// Checked here rather than where the endpoint is built: setupGetAvailableScopes
	// takes it straight off the unauthenticated first-run setup form, so the only
	// place every caller is covered is the one that makes the request.
	if !tokenEndpointPattern.MatchString(authEndpoint) {
		slog.Error("refusing to request a token from a malformed endpoint", "authEndpoint", authEndpoint)
		return nil, fmt.Errorf("invalid UAA token endpoint: %q", authEndpoint)
	}

	req, err := http.NewRequest("POST", authEndpoint, strings.NewReader(body.Encode()))
	if err != nil {
		const msg = "failed to create request for UAA"
		slog.Error(msg, "authEndpoint", authEndpoint, "error", err)
		return nil, fmt.Errorf("%s: %w", msg, err)
	}

	req.SetBasicAuth(url.QueryEscape(client), url.QueryEscape(clientSecret))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationForm)

	var h http.Client
	if guarded {
		h = p.GetGuardedHttpClient(skipSSLValidation)
	} else {
		h = p.GetHttpClientForRequest(req, skipSSLValidation, caCert)
	}
	return p.doUAATokenRequest(&h, req, authEndpoint)
}

// getUAATokenUsing is getUAAToken with the caller's HTTP client.
func (p *portalProxy) getUAATokenUsing(h *http.Client, body url.Values, client, clientSecret, authEndpoint string) (*api.UAAResponse, error) {
	if !tokenEndpointPattern.MatchString(authEndpoint) {
		slog.Error("refusing to request a token from a malformed endpoint", "authEndpoint", authEndpoint)
		return nil, fmt.Errorf("invalid UAA token endpoint: %q", authEndpoint)
	}
	req, err := http.NewRequest("POST", authEndpoint, strings.NewReader(body.Encode()))
	if err != nil {
		return nil, fmt.Errorf("failed to create request for UAA: %w", err)
	}
	req.SetBasicAuth(url.QueryEscape(client), url.QueryEscape(clientSecret))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationForm)
	return p.doUAATokenRequest(h, req, authEndpoint)
}

func (p *portalProxy) doUAATokenRequest(h *http.Client, req *http.Request, authEndpoint string) (*api.UAAResponse, error) {
	res, err := h.Do(req)
	if err != nil || res.StatusCode != http.StatusOK {
		slog.Error("error performing the http request", "authEndpoint", authEndpoint, "response", res, "error", err)
		return nil, api.LogHTTPError(res, err)
	}

	defer func() { _ = res.Body.Close() }()

	var response api.UAAResponse

	dec := json.NewDecoder(res.Body)
	if err = dec.Decode(&response); err != nil {
		slog.Error("error decoding the UAA response", "authEndpoint", authEndpoint, "error", err)
		return nil, fmt.Errorf("getUAAToken Decode: %s", err)
	}

	return &response, nil
}

// GetUAATokenRecord fetched the uaa token for the given user, from our store
func (p *portalProxy) GetUAATokenRecord(userGUID string) (api.TokenRecord, error) {
	slog.Debug("GetUAATokenRecord", "user", userGUID)

	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		slog.Error("database error getting the repo for the UAA token", "error", err)
		return api.TokenRecord{}, err
	}

	tr, err := tokenRepo.FindAuthToken(userGUID, p.Config.EncryptionKeyInBytes)
	if err != nil {
		slog.Error("database error finding the UAA token", "user", userGUID, "error", err)
		return api.TokenRecord{}, err
	}

	return tr, nil
}

// RefreshUAAToken refreshes the UAA Token for the user using the refresh token, then updates our store
func (p *portalProxy) RefreshUAAToken(userGUID string) (t api.TokenRecord, err error) {
	slog.Debug("RefreshUAAToken", "user", userGUID)

	userToken, err := p.GetUAATokenRecord(userGUID)
	if err != nil {
		return t, fmt.Errorf("UAA Token info could not be found for user with GUID %s", userGUID)
	}

	uaaRes, err := p.getUAATokenWithRefreshToken(p.Config.ConsoleConfig.SkipSSLValidation, "", userToken.RefreshToken,
		p.Config.ConsoleConfig.ConsoleClient, p.Config.ConsoleConfig.ConsoleClientSecret, p.getUAAIdentityEndpoint(), "")
	if err != nil {
		err = fmt.Errorf("UAA Token refresh request failed: %v", err)
	} else {
		u, err := p.verifyUAAToken(uaaRes.AccessToken, p.consoleUAAKeySource())
		if err != nil {
			slog.Error("could not verify the refreshed UAA token", "user", userGUID, "error", err)
			return t, fmt.Errorf("could not get user token info from access token")
		}

		u.UserGUID = userGUID

		t, err = p.saveAuthToken(*u, uaaRes.AccessToken, uaaRes.RefreshToken)
		if err != nil {
			return t, fmt.Errorf("couldn't save new UAA token: %v", err)
		}
	}
	return t, err
}

//SSO
//SSO Login will be refactored at a later date

// ssoLoginToUAA is a callback invoked after the UAA login flow has completed and during logout
// We use a single callback so this can be allow-listed in the client
func (p *portalProxy) ssoLoginToUAA(c *echo.Context) error {
	// Signing in to the console (and the logout return) only exists when SSO
	// login is on. A callback for an endpoint (guid) has its own checks.
	if len(c.QueryParam("guid")) == 0 && !p.Config.SSOLogin {
		return api.NewHTTPShadowError(
			http.StatusNotFound,
			"SSO Login is not enabled",
			"SSO Login is not enabled")
	}

	state := c.QueryParam("state")

	stateErr := validateSSORedirectState(state, p.Config.SSOAllowList, c.Request())
	if stateErr != nil {
		return stateErr
	}
	// We use the same callback URL for both UAA and endpoint login
	// Check if it is an endpoint login and dens to the right handler
	endpointGUID := c.QueryParam("guid")
	if len(endpointGUID) > 0 {
		return p.ssoLoginToCNSI(c)
	}

	if state == "logout" {
		return c.Redirect(http.StatusTemporaryRedirect, "/login?SSO_Message=You+have+been+logged+out")
	}
	if err := p.checkSSONonce(c); err != nil {
		return err
	}
	_, err := p.loginToUAA(c)
	if err != nil {
		// Send error as query string param
		msg := err.Error()
		if httpError, ok := err.(api.ErrHTTPShadow); ok {
			msg = httpError.UserFacingError
		}
		if httpError, ok := err.(api.ErrHTTPRequest); ok {
			slog.Info("SSO login failed", "status", httpError.Status, "response", httpError.Response)
			msg = "Access Denied"
		}
		state = fmt.Sprintf("%s/login?SSO_Message=%s", state, url.QueryEscape(msg))
	}

	return c.Redirect(http.StatusTemporaryRedirect, state)
}

// ssoLogoutOfUAA performs SSO logout from the UAA
func (p *portalProxy) ssoLogoutOfUAA(c *echo.Context) error {
	if !p.Config.SSOLogin {
		err := api.NewHTTPShadowError(
			http.StatusNotFound,
			"SSO Login is not enabled",
			"SSO Login is not enabled")
		return err
	}

	state := c.QueryParam("state")
	if len(state) == 0 {
		err := api.NewHTTPShadowError(
			http.StatusUnauthorized,
			"SSO Login: State parameter missing",
			"SSO Login: State parameter missing")
		return err
	}

	// Redirect to the UAA to logout of the UAA session as well (if configured to do so), otherwise redirect back to the UI login page
	var redirectURL string
	if p.hasSSOOption("logout") {
		redirectURL = fmt.Sprintf("%s/logout.do?client_id=%s&redirect=%s", p.Config.ConsoleConfig.UAAEndpoint, p.Config.ConsoleConfig.ConsoleClient, url.QueryEscape(getSSORedirectURI(state, "logout", "")))
	} else {
		redirectURL = "/login?SSO_Message=You+have+been+logged+out"
	}
	return c.Redirect(http.StatusTemporaryRedirect, redirectURL)
}

// hasSSOOption returns whether or not SSO is enabled
func (p *portalProxy) hasSSOOption(option string) bool {
	// Remove all spaces
	opts := stringutils.RemoveSpaces(p.Config.SSOOptions)

	// Split based on ','
	options := strings.Split(opts, ",")
	return stringutils.ArrayContainsString(options, option)
}

// initSSOlogin performs SSO Login via UAA
func (p *portalProxy) initSSOlogin(c *echo.Context) error {
	if !p.Config.SSOLogin {
		err := api.NewHTTPShadowError(
			http.StatusNotFound,
			"SSO Login is not enabled",
			"SSO Login is not enabled")
		return err
	}

	state := c.QueryParam("state")
	stateErr := validateSSORedirectState(state, p.Config.SSOAllowList, c.Request())
	if stateErr != nil {
		return stateErr
	}

	nonce, err := p.startSSONonce(c)
	if err != nil {
		return err
	}

	redirectURL := fmt.Sprintf("%s/oauth/authorize?response_type=code&client_id=%s&redirect_uri=%s&state=%s", p.Config.ConsoleConfig.AuthorizationEndpoint, p.Config.ConsoleConfig.ConsoleClient, url.QueryEscape(getSSORedirectURI(state, state, "")), url.QueryEscape(nonce))
	return c.Redirect(http.StatusTemporaryRedirect, redirectURL)
}

func validateSSORedirectState(state string, allowListStr string, req *http.Request) error {
	if len(state) == 0 {
		err := api.NewHTTPShadowError(
			http.StatusUnauthorized,
			"SSO Login: State parameter missing",
			"SSO Login: State parameter missing")
		return err
	}
	if !safeSSORedirectState(state, allowListStr, req) {
		err := api.NewHTTPShadowError(
			http.StatusUnauthorized,
			"SSO Login: Disallowed redirect state",
			"SSO Login: Disallowed redirect state")
		return err
	}

	return nil
}

func safeSSORedirectState(state string, allowListStr string, req *http.Request) bool {
	if len(allowListStr) == 0 {
		// No allow-list configured: only come back to this console.
		return isOwnOriginState(state, req)
	}

	allowList := strings.Split(allowListStr, ",")
	for _, n := range allowList {
		if stringutils.CompareURL(state, n) {
			return true
		}
	}
	return false
}

// isOwnOriginState reports whether an SSO return state leads back to the host
// the request was made to: the logout marker, a path on this host, or an
// http(s) URL for this host.
func isOwnOriginState(state string, req *http.Request) bool {
	if state == "logout" {
		return true
	}
	if strings.HasPrefix(state, "/") {
		return !strings.HasPrefix(state, "//") && !strings.Contains(state, "\\")
	}
	u, err := url.Parse(state)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || req == nil {
		return false
	}
	if strings.EqualFold(u.Host, req.Host) {
		return true
	}
	fwd := req.Header.Get("X-Forwarded-Host")
	return fwd != "" && strings.EqualFold(u.Host, fwd)
}

// getSSORedirectURI gets the SSO redirect uri for the given endpoint and state
func getSSORedirectURI(base string, state string, endpointGUID string) string {
	baseURL, _ := url.Parse(base)
	baseURL.Path = ""
	baseURL.RawQuery = ""
	baseURLString := strings.TrimRight(baseURL.String(), "?")

	returnURL := fmt.Sprintf("%s/pp/v1/auth/sso_login_callback?state=%s", baseURLString, url.QueryEscape(state))
	if len(endpointGUID) > 0 {
		returnURL = fmt.Sprintf("%s&guid=%s", returnURL, endpointGUID)
	}
	return returnURL
}
