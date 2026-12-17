package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/localusers"
)

// More fields will be moved into here as global portalProxy struct is phased out
type localAuth struct {
	databaseConnectionPool *sql.DB
	localUserScope         string
	p                      *portalProxy
}

func (a *localAuth) ShowConfig(config *api.ConsoleConfig) {
	// Aligned startup banner, not a queryable record - see uaaAuth.ShowConfig.
	slog.Info(fmt.Sprintf("... Local User              : %s", config.LocalUser))
	slog.Info(fmt.Sprintf("... Local User Scope        : %s", config.LocalUserScope))
}

// Login provides Local-auth specific Stratos login
func (a *localAuth) Login(c *echo.Context) error {

	//This check will remain in until auth is factored down into its own package
	if api.AuthEndpointTypes[a.p.Config.ConsoleConfig.AuthEndpointType] != api.Local {
		err := api.NewHTTPShadowError(
			http.StatusNotFound,
			"Local Login is not enabled",
			"Local Login is not enabled")
		return err
	}

	//Perform the login and fetch session values if successful
	userGUID, username, err := a.localLogin(c)

	if err != nil {
		//Login failed, return response.
		errMessage := err.Error()
		err := api.NewHTTPShadowError(
			http.StatusUnauthorized,
			errMessage,
			"Login failed: %v", err)
		return err
	}

	err = a.generateLoginSuccessResponse(c, userGUID, username)

	return err
}

// Logout provides Local-auth specific Stratos login
func (a *localAuth) Logout(c *echo.Context) error {
	return a.logout(c)
}

// GetUsername gets the user name for the specified local user
func (a *localAuth) GetUsername(userid string) (string, error) {
	slog.Debug("GetUsername", "user", userid)

	localUsersRepo, err := localusers.NewPgsqlLocalUsersRepository(a.databaseConnectionPool)
	if err != nil {
		slog.Error("database error getting the repo for local users", "error", err)
		return "", err
	}

	localUser, err := localUsersRepo.FindUser(userid)
	if err != nil {
		slog.Error("error fetching the username for the local user", "user", userid, "error", err)
		return "", err
	}

	return localUser.Username, nil
}

// GetUser gets the user guid for the specified local user
func (a *localAuth) GetUser(userGUID string) (*api.ConnectedUser, error) {
	slog.Debug("GetUser", "user", userGUID)

	localUsersRepo, err := localusers.NewPgsqlLocalUsersRepository(a.databaseConnectionPool)
	if err != nil {
		slog.Error("database error getting the repo for local users", "error", err)
		return nil, err
	}

	user, err := localUsersRepo.FindUser(userGUID)
	if err != nil {
		return nil, err
	}

	uaaAdmin := api.IsConsoleAdmin(api.SplitScopeList(user.Scope), a.p.Config.ConsoleConfig.ConsoleAdminScope)

	scopes := make([]string, 3)
	scopes[0] = user.Scope
	scopes[1] = "password.write"
	scopes[2] = "scim.write"

	connectdUser := &api.ConnectedUser{
		GUID:   userGUID,
		Name:   user.Username,
		Admin:  uaaAdmin,
		Scopes: scopes,
	}

	return connectdUser, nil
}

// VerifyAPIKeyOwner checks that the local user who owns an API key still exists.
func (a *localAuth) VerifyAPIKeyOwner(userGUID string) error {
	localUsersRepo, err := localusers.NewPgsqlLocalUsersRepository(a.databaseConnectionPool)
	if err != nil {
		return err
	}
	_, err = localUsersRepo.FindPasswordHash(userGUID)
	return err
}

func (a *localAuth) BeforeVerifySession(c *echo.Context) {}

// VerifySession verifies the session the specified local user, currently just verifies user exists
func (a *localAuth) VerifySession(c *echo.Context, sessionUser string, sessionExpireTime int64) error {
	localUsersRepo, err := localusers.NewPgsqlLocalUsersRepository(a.databaseConnectionPool)
	if err != nil {
		slog.Error("database error getting the repo for local users", "error", err)
		return err
	}

	_, err = localUsersRepo.FindPasswordHash(sessionUser)
	return err
}

// localLogin verifies local user credentials against our DB
func (a *localAuth) localLogin(c *echo.Context) (string, string, error) {
	slog.Debug("doLocalLogin")

	username := c.FormValue("username")
	password := c.FormValue("password")

	if len(username) == 0 || len(password) == 0 {
		return "", username, errors.New("needs usernameand password")
	}

	localUsersRepo, err := localusers.NewPgsqlLocalUsersRepository(a.databaseConnectionPool)
	if err != nil {
		slog.Error("database error getting the repo for local users", "error", err)
		return "", username, err
	}

	var scopeOK bool
	var hash []byte
	var authError error
	var localUserScope string

	// Get the GUID for the specified user
	guid, err := localUsersRepo.FindUserGUID(username)
	if err != nil {
		// Take as long as a known user would, so the timing does not say
		// whether the user exists.
		_ = crypto.BurnPasswordCheck(password)
		return guid, username, fmt.Errorf("access Denied - Invalid username/password credentials")
	}

	//Attempt to find the password has for the given user
	if hash, authError = localUsersRepo.FindPasswordHash(guid); authError != nil {
		authError = fmt.Errorf("access Denied - Invalid username/password credentials")
		//Check the password hash
	} else if authError = crypto.CheckPasswordHash(password, hash); authError != nil {
		authError = fmt.Errorf("access Denied - Invalid username/password credentials")
	} else {
		//Ensure the local user has some kind of admin role configured and we check for it here
		localUserScope, authError = localUsersRepo.FindUserScope(guid)
		scopeOK = api.HasScope(api.SplitScopeList(localUserScope), api.SplitScopeList(a.localUserScope)...)
		if (authError != nil) || (!scopeOK) {
			authError = fmt.Errorf("access Denied - User scope invalid")
		} else {
			//Update the last login time here if login was successful
			loginTime := time.Now()
			if updateLoginTimeErr := localUsersRepo.UpdateLastLoginTime(guid, loginTime); updateLoginTimeErr != nil {
				slog.Error("failed to update the last login time", "user", guid, "error", updateLoginTimeErr)
			}
		}
	}
	return guid, username, authError
}

// generateLoginSuccessResponse
func (a *localAuth) generateLoginSuccessResponse(c *echo.Context, userGUID string, username string) error {
	slog.Debug("generateLoginResponse", "user", userGUID, "username", username)

	var err error
	expiry := sessionNeverExpires
	// LOCAL_SESSION_MAX_AGE gives local sessions a real lifetime.
	if maxAge := a.p.Config.LocalSessionMaxAgeInSecs; maxAge > 0 {
		expiry = time.Now().Add(time.Duration(maxAge) * time.Second).Unix()
	}

	sessionValues := make(map[string]interface{})
	sessionValues["user_id"] = userGUID
	sessionValues["exp"] = expiry

	if err = a.p.setLoginSession(c, sessionValues); err != nil {
		return err
	}

	//Makes sure the client gets the right session expiry time
	if err = a.p.handleSessionExpiryHeader(c); err != nil {
		return err
	}

	resp := &api.LoginRes{
		Account:     username,
		TokenExpiry: expiry,
		APIEndpoint: nil,
		Admin:       true,
	}

	if jsonString, err := json.Marshal(resp); err == nil {
		// Add XSRF Token
		a.p.ensureXSRFToken(c)
		c.Response().Header().Set("Content-Type", "application/json")
		if _, err := c.Response().Write(jsonString); err != nil {
			return err
		}
	}

	return err
}

// logout
func (a *localAuth) logout(c *echo.Context) error {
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
