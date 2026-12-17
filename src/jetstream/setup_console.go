package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/console_config"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/localusers"
)

const (
	setupRequestRegex      = "^/pp/v1/setup/save$"
	setupCheckRequestRegex = "^/pp/v1/setup/check$"
	versionRequestRegex    = "^/pp/v1/version$"
	pingRequestRegex       = "^/pp/v1/ping$"
	backendRequestRegex    = "^/pp/v1/"
	apiRequestRegex        = "^/api/v1/"
	systemGroupName        = "env"
)

// maxLocalPasswordBytes is the longest password bcrypt can hash.
const maxLocalPasswordBytes = 72

// localPasswordPlaceholder is stored in place of the local admin's password,
// which is never kept. It is never a valid password for the account.
const localPasswordPlaceholder = "--"

// setupTokenHeader carries the setup token, when the operator has set one.
const setupTokenHeader = "X-Stratos-Setup-Token"

// setupToken returns the token first-run setup requires, and whether one is
// required at all. SETUP_TOKEN_REQUIRED (default true) can turn the
// requirement off. A configured SETUP_TOKEN is used as given; with none, a
// random token is made once and kept for the life of the process.
func (p *portalProxy) setupToken() (string, bool) {
	required, err := strconv.ParseBool(p.Env().String("SETUP_TOKEN_REQUIRED", "true"))
	if err == nil && !required {
		return "", false
	}
	if token, ok := p.Env().Lookup("SETUP_TOKEN"); ok && len(token) > 0 {
		return token, true
	}
	p.setupTokenOnce.Do(func() {
		b := make([]byte, 18)
		if _, err := rand.Read(b); err != nil {
			// Without randomness no token can be made; a token nobody can
			// guess is still needed, so use one nobody is told.
			b = []byte(uuid.New().String())
		}
		p.generatedSetupToken = base64.RawURLEncoding.EncodeToString(b)
	})
	return p.generatedSetupToken, true
}

// announceSetupToken tells the operator, in the server log only, what the
// setup token is when Jetstream made it, and warns when setup needs none.
func (p *portalProxy) announceSetupToken() {
	token, required := p.setupToken()
	switch {
	case !required:
		slog.Warn("first-run setup is open to anyone who can reach this console (SETUP_TOKEN_REQUIRED is false)")
	case p.generatedSetupToken != "" && token == p.generatedSetupToken:
		slog.Warn("First-run setup needs a setup token. Paste this token into the Setup token field on the setup page, or set SETUP_TOKEN to choose your own",
			"setup_token", token)
	default:
		slog.Info("first-run setup needs the setup token set in SETUP_TOKEN")
	}
}

// checkSetupToken requires the setup token on the first-run setup requests,
// unless SETUP_TOKEN_REQUIRED turns that off.
func (p *portalProxy) checkSetupToken(c *echo.Context) error {
	want, required := p.setupToken()
	if !required {
		return nil
	}
	got := c.Request().Header.Get(setupTokenHeader)
	if len(got) == 0 {
		got = c.FormValue("setup_token")
	}
	if subtle.ConstantTimeCompare([]byte(got), []byte(want)) != 1 {
		return api.NewHTTPShadowError(
			http.StatusUnauthorized,
			"A valid setup token is required - find it in the console's server log or in SETUP_TOKEN",
			"Refused a setup request without a valid setup token")
	}
	return nil
}

func parseConsoleConfigFromForm(c *echo.Context) (*api.ConsoleConfig, error) {
	consoleConfig := new(api.ConsoleConfig)

	// Local admin user configuration?
	password := c.FormValue("local_admin_password")
	if len(password) > 0 {
		// bcrypt cannot hash more than 72 bytes. Say so now, before anything
		// is saved, rather than fail to create the account afterwards.
		if len(password) > maxLocalPasswordBytes {
			return nil, echo.NewHTTPError(http.StatusBadRequest,
				fmt.Sprintf("The password must be at most %d bytes long", maxLocalPasswordBytes))
		}
		consoleConfig.LocalUserPassword = password
		consoleConfig.AuthEndpointType = "local"
		return consoleConfig, nil
	}

	url, err := url.Parse(c.FormValue("uaa_endpoint"))
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Invalid UAA Endpoint value")
	}

	consoleConfig.UAAEndpoint = url
	// Default auth endpoint to the same value as UAA Endpoint when setup via the UI setup (for now)
	consoleConfig.AuthorizationEndpoint = url
	consoleConfig.ConsoleClient = c.FormValue("console_client")
	consoleConfig.ConsoleClientSecret = c.FormValue("console_client_secret")

	skipSSLValidation, err := strconv.ParseBool(c.FormValue("skip_ssl_validation"))
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Invalid Skip SSL Validation value")
	}
	consoleConfig.SkipSSLValidation = skipSSLValidation

	ssoLogin, err := strconv.ParseBool(c.FormValue("use_sso"))
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, "Invalid Use SSO value")
	}
	consoleConfig.UseSSO = ssoLogin
	consoleConfig.ConsoleAdminScope = c.FormValue("console_admin_scope")

	return consoleConfig, nil
}

const setupUAACheckFailed = "Could not verify the UAA settings - check the UAA endpoint, client ID, secret and credentials"

// getUAATokenForSetup asks the UAA for a token with the credentials typed into
// the setup form. The endpoint comes from a request nobody has signed in for,
// so the connection is refused when it goes to a loopback or link-local
// address. SETUP_ALLOW_LOCAL_UAA=true lifts that, for a UAA running on the
// same host as the console (a development setup).
func (p *portalProxy) getUAATokenForSetup(skipSSLValidation bool, username, password, client, clientSecret, authEndpoint string) (*api.UAAResponse, error) {
	body := url.Values{}
	body.Set("grant_type", "password")
	body.Set("username", username)
	body.Set("password", password)
	body.Set("response_type", "token")

	if allow, _ := strconv.ParseBool(p.Env().String("SETUP_ALLOW_LOCAL_UAA", "false")); allow {
		return p.getUAAToken(body, skipSSLValidation, "", client, clientSecret, authEndpoint)
	}
	guarded := p.GetGuardedHttpClient(skipSSLValidation)
	return p.getUAATokenUsing(&guarded, body, client, clientSecret, authEndpoint)
}

// Check the initial parameter set and fetch the list of available scopes
// This does not persist the configuration to the database at this stage
func (p *portalProxy) setupGetAvailableScopes(c *echo.Context) error {

	// Check if already set up
	if p.GetConfig().ConsoleConfig.IsSetupComplete() {
		return c.NoContent(http.StatusServiceUnavailable)
	}

	if err := p.checkSetupToken(c); err != nil {
		return err
	}

	consoleConfig, err := parseConsoleConfigFromForm(c)
	if err != nil {
		return err
	}

	username := c.FormValue("username")
	password := c.FormValue("password")

	// Authenticate with UAA. Whatever goes wrong, the caller hears the same
	// thing: this request comes from a page anyone can reach before setup, so
	// it must not say whether a host is up, or why a connection failed.
	authEndpoint := fmt.Sprintf("%s/oauth/token", consoleConfig.UAAEndpoint)
	uaaRes, err := p.getUAATokenForSetup(consoleConfig.SkipSSLValidation, username, password, consoleConfig.ConsoleClient, consoleConfig.ConsoleClientSecret, authEndpoint)
	if err != nil {
		return api.NewHTTPShadowError(
			http.StatusBadRequest,
			setupUAACheckFailed,
			"Could not verify the UAA settings given to setup: %s", err)
	}

	userTokenInfo, err := p.GetUserTokenInfo(uaaRes.AccessToken)
	if err != nil {
		return api.NewHTTPShadowError(
			http.StatusBadRequest,
			setupUAACheckFailed,
			"Could not read the UAA token given to setup: %s", err)
	}

	return c.JSON(http.StatusOK, userTokenInfo)
}

func saveConsoleConfig(consoleRepo console_config.Repository, consoleConfig *api.ConsoleConfig) error {
	if api.AuthEndpointTypes[consoleConfig.AuthEndpointType] == api.Local {
		return saveLocalUserConsoleConfig(consoleRepo, consoleConfig)
	}

	return saveUAAConsoleConfig(consoleRepo, consoleConfig)
}

func saveLocalUserConsoleConfig(consoleRepo console_config.Repository, consoleConfig *api.ConsoleConfig) error {

	slog.Debug("saveLocalUserConsoleConfig")

	if err := consoleRepo.SetValue(systemGroupName, "AUTH_ENDPOINT_TYPE", "local"); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "CONSOLE_ADMIN_SCOPE", "stratos.admin"); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "LOCAL_USER", "admin"); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "LOCAL_USER_SCOPE", "stratos.admin"); err != nil {
		return err
	}

	// Do not save the raw password - we will create the account during setup, so we don't need it beyond that
	// We need to store a value so that console believes everything is setup - but we have created the account
	// already, so we don't need to save the actual password
	if err := consoleRepo.SetValue(systemGroupName, "LOCAL_USER_PASSWORD", localPasswordPlaceholder); err != nil {
		return err
	}

	return nil
}

func saveUAAConsoleConfig(consoleRepo console_config.Repository, consoleConfig *api.ConsoleConfig) error {
	// Don't dump the whole struct — it contains the client secret
	slog.Debug("Saving ConsoleConfig", "uaaEndpoint", consoleConfig.UAAEndpoint)

	if err := consoleRepo.SetValue(systemGroupName, "UAA_ENDPOINT", consoleConfig.UAAEndpoint.String()); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "AUTHORIZATION_ENDPOINT", consoleConfig.AuthorizationEndpoint.String()); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "CONSOLE_CLIENT", consoleConfig.ConsoleClient); err != nil {
		return err
	}

	// The secret is saved as it is in the config: setupSaveConfig has
	// encrypted it (see sealSetupSecrets).
	if err := consoleRepo.SetValue(systemGroupName, consoleClientSecretName, consoleConfig.ConsoleClientSecret); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "SKIP_SSL_VALIDATION", strconv.FormatBool(consoleConfig.SkipSSLValidation)); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "SSO_LOGIN", strconv.FormatBool(consoleConfig.UseSSO)); err != nil {
		return err
	}

	if err := consoleRepo.SetValue(systemGroupName, "CONSOLE_ADMIN_SCOPE", consoleConfig.ConsoleAdminScope); err != nil {
		return err
	}

	return nil
}

// Save the console setup data to the database
func (p *portalProxy) setupSaveConfig(c *echo.Context) error {

	slog.Debug("setupSaveConfig")

	consoleRepo, err := console_config.NewPostgresConsoleConfigRepository(p.DatabaseConnectionPool)
	if err != nil {
		return echo.NewHTTPError(http.StatusForbidden, "Failed to connect to Database!")
	}

	// Check if already set up
	if p.GetConfig().ConsoleConfig.IsSetupComplete() {
		return c.NoContent(http.StatusServiceUnavailable)
	}

	if err := p.checkSetupToken(c); err != nil {
		return err
	}

	consoleConfig, err := parseConsoleConfigFromForm(c)
	if err != nil {
		return err
	}

	// Make the local admin account first. Saving the config is what records
	// setup as done, so a failure here leaves setup open to try again.
	if api.AuthEndpointTypes[consoleConfig.AuthEndpointType] == api.Local {
		if err := p.createSetupLocalUser(consoleConfig); err != nil {
			return api.NewHTTPShadowError(
				http.StatusInternalServerError,
				"Failed to create the local admin user",
				"Creating the local admin user failed due to %s", err)
		}
	}

	if err := p.sealSetupSecrets(consoleConfig); err != nil {
		return api.NewHTTPShadowError(
			http.StatusInternalServerError,
			"Failed to store Console configuration data",
			"Console configuration data storage failed due to %s", err)
	}

	err = saveConsoleConfig(consoleRepo, consoleConfig)
	if err != nil {
		return api.NewHTTPShadowError(
			http.StatusInternalServerError,
			"Failed to store Console configuration data",
			"Console configuration data storage failed due to %s", err)
	}

	// If setting up with a local admin user, then log the user in
	if api.AuthEndpointTypes[consoleConfig.AuthEndpointType] == api.Local {
		consoleConfig.LocalUser = "admin"
		if consoleConfig.IsSetupComplete() {
			p.GetConfig().ConsoleConfig.AuthEndpointType = "local"
			if err := p.InitStratosAuthService(api.Local); err != nil {
				return err
			}
			c.Request().Form.Add("username", "admin")
			c.Request().Form.Add("password", consoleConfig.LocalUserPassword)
			c.Request().RequestURI = "/pp/v1/login"
			if err := setupInitialiseLocalUsersConfiguration(consoleConfig, p); err != nil {
				return err
			}
			p.markSetupComplete()
			return p.consoleLogin(c)
		}
	}

	p.markSetupComplete()
	return c.NoContent(http.StatusOK)
}

func (p *portalProxy) initialiseConsoleConfig(envLookup *env.VarSet) (*api.ConsoleConfig, error) {
	slog.Debug("initialiseConsoleConfig")

	consoleConfig := &api.ConsoleConfig{}
	if err := config.Load(consoleConfig, envLookup.Lookup); err != nil {
		return consoleConfig, fmt.Errorf("unable to load Console configuration. %v", err)
	}
	consoleConfig.ConsoleClientSecret = p.openConsoleClientSecret(consoleConfig.ConsoleClientSecret)

	if len(consoleConfig.AuthEndpointType) == 0 {
		//return consoleConfig, errors.New("AUTH_ENDPOINT_TYPE not found")
		//Until front-end support is implemented, default to "remote" if AUTH_ENDPOINT_TYPE is not set
		consoleConfig.AuthEndpointType = string(api.Remote)
	}

	val, endpointTypeSupported := api.AuthEndpointTypes[consoleConfig.AuthEndpointType]
	if endpointTypeSupported {
		switch val {
		case api.AuthNone:
			return consoleConfig, nil
		case api.Local:
			//Auth endpoint type is set to "local", so load the local user config
			err := initialiseLocalUsersConfiguration(consoleConfig, p)
			if err != nil {
				return consoleConfig, err
			}
		case api.Remote:
			// Auth endpoint type is set to "remote", so need to load local user config vars
			// Default authorization endpoint to be UAA endpoint
			if consoleConfig.AuthorizationEndpoint == nil {
				// No Authorization endpoint
				consoleConfig.AuthorizationEndpoint = consoleConfig.UAAEndpoint
				slog.Debug("Using the UAA endpoint as the auth endpoint", "authEndpoint", consoleConfig.AuthorizationEndpoint)
			}
		default:
			//Auth endpoint type has been set to an invalid value
			return consoleConfig, errors.New("AUTH_ENDPOINT_TYPE must be set to either \"local\" or \"remote\"")
		}
	} else {
		return consoleConfig, errors.New("AUTH_ENDPOINT_TYPE not found")
	}

	return consoleConfig, nil
}

func initialiseLocalUsersConfiguration(consoleConfig *api.ConsoleConfig, p *portalProxy) error {

	var err error
	localUserName, found := p.Env().Lookup("LOCAL_USER")
	if !found {
		err = errors.New("LOCAL_USER not found")
	}
	localUserPassword, found := p.Env().Lookup("LOCAL_USER_PASSWORD")
	if !found {
		err = errors.New("LOCAL_USER_PASSWORD not found")
	}
	localUserScope, found := p.Env().Lookup("LOCAL_USER_SCOPE")
	if !found {
		err = errors.New("LOCAL_USER_SCOPE not found")
	}
	if err != nil {
		return err
	}

	consoleConfig.LocalUserScope = localUserScope
	consoleConfig.LocalUser = localUserName
	consoleConfig.LocalUserPassword = localUserPassword

	return setupInitialiseLocalUsersConfiguration(consoleConfig, p)
}

func setupInitialiseLocalUsersConfiguration(consoleConfig *api.ConsoleConfig, p *portalProxy) error {

	localUsersRepo, err := localusers.NewPgsqlLocalUsersRepository(p.DatabaseConnectionPool)
	if err != nil {
		slog.Error("unable to initialise the Stratos local users config", "error", err)
		return err
	}

	// Don't add the user if they already exist
	_, err = localUsersRepo.FindUserGUID(consoleConfig.LocalUser)
	if err == nil {
		// Can't modify the user once created else we loose any updates that might have neen made
		return nil
	}

	// The stored placeholder is not a password: an account made with it would
	// have a password anyone could guess.
	password := consoleConfig.LocalUserPassword
	if len(password) == 0 || password == localPasswordPlaceholder {
		err = errors.New("no local user password is available to create the account")
		slog.Error("unable to initialise the Stratos local user", "username", consoleConfig.LocalUser, "error", err)
		return err
	}

	userGUID := uuid.New().String()
	passwordHash, err := crypto.HashPassword(password)
	if err != nil {
		slog.Error("unable to initialise the Stratos local user", "username", consoleConfig.LocalUser, "error", err)
		return err
	}
	scope := consoleConfig.LocalUserScope
	email := ""
	user := api.LocalUser{UserGUID: userGUID, PasswordHash: passwordHash, Username: consoleConfig.LocalUser, Email: email, Scope: scope, GivenName: "Admin", FamilyName: "User"}

	err = localUsersRepo.AddLocalUser(user)
	if err != nil {
		slog.Error("unable to add the Stratos local user", "user", userGUID, "username", consoleConfig.LocalUser, "error", err)
	}

	return err
}

// setupComplete is set once first-run setup is done. The setup middleware
// reads it on every request, so a finished setup takes effect without a
// restart.
var setupComplete atomic.Bool

// markSetupComplete reloads the saved config and, when it is complete, lets
// requests through the setup middleware.
func (p *portalProxy) markSetupComplete() {
	if checkSetupComplete(p) {
		setupComplete.Store(true)
	}
}

func (p *portalProxy) SetupMiddleware() echo.MiddlewareFunc {

	return func(h echo.HandlerFunc) echo.HandlerFunc {

		if !setupComplete.Load() {
			p.announceSetupToken()
			// Load the config from the database again
			p.markSetupComplete()
		}

		if setupComplete.Load() {
			// No-op in case the instance has been setup
			return func(c *echo.Context) error {
				return h(c)
			}
		}

		// Check URL - only let setup and vesions requests through
		return func(c *echo.Context) error {
			if setupComplete.Load() {
				return h(c)
			}

			requestURLPath := c.Request().URL.Path

			isSetupRequest, _ := regexp.MatchString(setupRequestRegex, requestURLPath)
			if !isSetupRequest {
				isSetupRequest, _ = regexp.MatchString(setupCheckRequestRegex, requestURLPath)
			}
			if isSetupRequest {
				return h(c)
			}

			isVersionRequest, _ := regexp.MatchString(versionRequestRegex, requestURLPath)
			if isVersionRequest {
				return h(c)
			}

			isPingRequest, _ := regexp.MatchString(pingRequestRegex, requestURLPath)
			if isPingRequest {
				return h(c)
			}

			// Request is not a setup request, refuse backend requests and allow all others
			isBackendRequest, _ := regexp.MatchString(backendRequestRegex, requestURLPath)
			isAPIRequest, _ := regexp.MatchString(apiRequestRegex, requestURLPath)
			if !isBackendRequest && !isAPIRequest {
				return h(c)
			}

			// Request was a backend request other than a setup or version request
			c.Response().Header().Add("Stratos-Setup-Required", "true")
			return c.NoContent(http.StatusServiceUnavailable)
		}
	}
}

func checkSetupComplete(portalProxy *portalProxy) bool {

	consoleRepo, err := console_config.NewPostgresConsoleConfigRepository(portalProxy.DatabaseConnectionPool)
	if err != nil {
		slog.Warn("Failed to connect to the database", "error", err)
		return false
	}

	// This will reload the env config
	if err := console_config.InitializeConfEnvProvider(consoleRepo); err != nil {
		slog.Warn("unable to initialize the config environment provider", "error", err)
	}

	// Now that the config DB is an env provider, we can just use the env to fetch the setup values
	consoleConfig, err := portalProxy.initialiseConsoleConfig(portalProxy.Env())
	if err != nil {
		slog.Error("unable to load the console config", "error", err)
		return false
	}

	// If setup is complete, then store the config
	if consoleConfig.IsSetupComplete() {
		showStratosConfig(portalProxy, consoleConfig)
		portalProxy.Config.ConsoleConfig = consoleConfig
		portalProxy.Config.SSOLogin = consoleConfig.UseSSO
		portalProxy.Config.AuthEndpointType = consoleConfig.AuthEndpointType
		if err := portalProxy.InitStratosAuthService(api.AuthEndpointTypes[consoleConfig.AuthEndpointType]); err != nil {
			slog.Error("unable to initialise the Stratos auth service",
				"authEndpointType", consoleConfig.AuthEndpointType, "error", err)
		}
	}

	return consoleConfig.IsSetupComplete()
}
