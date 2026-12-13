package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	sqlmock "gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

// setupRequest runs the setup check handler, with the given operator
// settings, against a console that is not set up yet.
func setupRequest(t *testing.T, settings map[string]string, uaaURL string, headers map[string]string) error {
	t.Helper()
	req := setupMockReq("POST", "", map[string]string{
		"uaa_endpoint":   uaaURL,
		"console_client": "stratos",
		"username":       "admin",
		"password":       "pw",
		"use_sso":        "false",
	})
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	_, _, ctx, pp, db, _ := setupHTTPTest(req)
	t.Cleanup(func() { _ = db.Close() })
	pp.env = env.NewVarSet(env.WithMapLookup(settings))
	pp.Config.ConsoleConfig = &api.ConsoleConfig{AuthEndpointType: "remote"}
	return pp.setupGetAvailableScopes(ctx)
}

func shadowCode(t *testing.T, err error) (int, string) {
	t.Helper()
	var shadow api.ErrHTTPShadow
	require.ErrorAs(t, err, &shadow)
	return shadow.HTTPError.Code, shadow.UserFacingError
}

func TestSetupTokenRequiredWhenConfigured(t *testing.T) {
	uaa := setupMockServer(t, msRoute("/oauth/token"), msMethod("POST"), msStatus(http.StatusUnauthorized), msBody(`{}`))
	defer uaa.Close()
	settings := map[string]string{"SETUP_TOKEN": "s3cret", "SETUP_ALLOW_LOCAL_UAA": "true"}

	code, _ := shadowCode(t, setupRequest(t, settings, uaa.URL, nil))
	require.Equal(t, http.StatusUnauthorized, code, "no token")

	code, _ = shadowCode(t, setupRequest(t, settings, uaa.URL, map[string]string{setupTokenHeader: "wrong"}))
	require.Equal(t, http.StatusUnauthorized, code, "wrong token")

	// The right token gets past the gate and on to the UAA check, which
	// fails here because the stand-in UAA refuses the credentials.
	code, msg := shadowCode(t, setupRequest(t, settings, uaa.URL, map[string]string{setupTokenHeader: "s3cret"}))
	require.Equal(t, http.StatusBadRequest, code)
	require.Equal(t, setupUAACheckFailed, msg)
}

func TestSetupWithoutTokenSettingStaysOpen(t *testing.T) {
	uaa := setupMockServer(t, msRoute("/oauth/token"), msMethod("POST"), msStatus(http.StatusUnauthorized), msBody(`{}`))
	defer uaa.Close()

	code, _ := shadowCode(t, setupRequest(t, map[string]string{"SETUP_ALLOW_LOCAL_UAA": "true"}, uaa.URL, nil))
	require.Equal(t, http.StatusBadRequest, code, "reaches the UAA check, not refused for a token")
}

// The setup form names the UAA, so the check does not connect to loopback
// addresses unless the operator allows it, and every failure reads the same.
func TestSetupUAACheckRefusesLocalAddressesByDefault(t *testing.T) {
	uaa := setupMockServer(t, msRoute("/oauth/token"), msMethod("POST"), msStatus(http.StatusOK),
		msBody(`{"access_token":"x","refresh_token":"y"}`))
	defer uaa.Close()
	require.Contains(t, uaa.URL, "127.0.0.1")

	probe := func(settings map[string]string) error {
		_, _, _, pp, db, _ := setupHTTPTest(setupMockReq("POST", "", nil))
		defer db.Close()
		pp.env = env.NewVarSet(env.WithMapLookup(settings))
		_, err := pp.getUAATokenForSetup(true, "admin", "pw", "stratos", "", uaa.URL+"/oauth/token")
		return err
	}

	require.Error(t, probe(nil), "a loopback UAA is refused by default")
	require.NoError(t, probe(map[string]string{"SETUP_ALLOW_LOCAL_UAA": "true"}), "and reachable when the operator allows it")

	// Whatever the reason, the caller is told the same thing.
	code, msg := shadowCode(t, setupRequest(t, nil, uaa.URL, nil))
	require.Equal(t, http.StatusBadRequest, code)
	require.Equal(t, setupUAACheckFailed, msg)
}

func TestLocalSetupRefusesPasswordBcryptCannotHash(t *testing.T) {
	long := strings.Repeat("a", maxLocalPasswordBytes+1)
	req := setupMockReq("POST", "", map[string]string{"local_admin_password": long})
	_, ctx := setupEchoContext(httptest.NewRecorder(), req)
	_, err := parseConsoleConfigFromForm(ctx)
	require.Error(t, err)

	req = setupMockReq("POST", "", map[string]string{"local_admin_password": strings.Repeat("a", maxLocalPasswordBytes)})
	_, ctx = setupEchoContext(httptest.NewRecorder(), req)
	cfg, err := parseConsoleConfigFromForm(ctx)
	require.NoError(t, err)
	require.Equal(t, "local", cfg.AuthEndpointType)
}

// The stored placeholder is not a password. Starting again with it must not
// create a local user, but must leave an existing user alone.
func TestSetupInitialiseLocalUsersRefusesPlaceholderPassword(t *testing.T) {
	cfg := &api.ConsoleConfig{LocalUser: "admin", LocalUserScope: "stratos.admin", LocalUserPassword: localPasswordPlaceholder}

	t.Run("no user yet", func(t *testing.T) {
		_, _, _, pp, db, mock := setupHTTPTest(setupMockReq("POST", "", nil))
		defer db.Close()
		mock.ExpectQuery(findUserGUID).WillReturnRows(sqlmock.NewRows([]string{"user_guid"}))
		require.Error(t, setupInitialiseLocalUsersConfiguration(cfg, pp))
	})

	t.Run("user exists", func(t *testing.T) {
		_, _, _, pp, db, mock := setupHTTPTest(setupMockReq("POST", "", nil))
		defer db.Close()
		mock.ExpectQuery(findUserGUID).WillReturnRows(sqlmock.NewRows([]string{"user_guid"}).AddRow("guid-1"))
		require.NoError(t, setupInitialiseLocalUsersConfiguration(cfg, pp))
	})
}
