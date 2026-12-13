package main

import (
	"bytes"
	"encoding/json"
	"log/slog"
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

func standInUAA(t *testing.T) *httptest.Server {
	t.Helper()
	return setupMockServer(t, msRoute("/oauth/token"), msMethod("POST"), msStatus(http.StatusUnauthorized), msBody(`{}`))
}

// A configured SETUP_TOKEN is the token; anything else is refused.
func TestSetupTokenRequiredWhenConfigured(t *testing.T) {
	uaa := standInUAA(t)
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

// With nothing configured, setup still needs a token: the one made at
// start-up, which only the server log shows.
func TestSetupTokenRequiredByDefault(t *testing.T) {
	uaa := standInUAA(t)
	defer uaa.Close()
	settings := map[string]string{"SETUP_ALLOW_LOCAL_UAA": "true"}

	code, _ := shadowCode(t, setupRequest(t, settings, uaa.URL, nil))
	require.Equal(t, http.StatusUnauthorized, code, "no token")
}

func TestGeneratedSetupTokenIsAccepted(t *testing.T) {
	uaa := standInUAA(t)
	defer uaa.Close()

	_, _, _, pp, db, _ := setupHTTPTest(setupMockReq("POST", "", nil))
	defer db.Close()
	pp.env = env.NewVarSet(env.WithMapLookup(map[string]string{"SETUP_ALLOW_LOCAL_UAA": "true"}))
	pp.Config.ConsoleConfig = &api.ConsoleConfig{AuthEndpointType: "remote"}

	token, required := pp.setupToken()
	require.True(t, required)
	require.GreaterOrEqual(t, len(token), 20, "long enough to be unguessable")
	again, _ := pp.setupToken()
	require.Equal(t, token, again, "the same token for the life of the process")

	for _, tc := range []struct {
		name  string
		token string
		code  int
	}{{"generated token", token, http.StatusBadRequest}, {"another token", token + "x", http.StatusUnauthorized}} {
		req := setupMockReq("POST", "", map[string]string{
			"uaa_endpoint": uaa.URL, "console_client": "stratos", "username": "admin", "password": "pw", "use_sso": "false",
		})
		req.Header.Set(setupTokenHeader, tc.token)
		_, ctx := setupEchoContext(httptest.NewRecorder(), req)
		code, _ := shadowCode(t, pp.setupGetAvailableScopes(ctx))
		require.Equal(t, tc.code, code, tc.name)
	}
}

// A configured token wins over a generated one.
func TestConfiguredSetupTokenBeatsGenerated(t *testing.T) {
	_, _, _, pp, db, _ := setupHTTPTest(setupMockReq("POST", "", nil))
	defer db.Close()
	pp.env = env.NewVarSet(env.WithMapLookup(map[string]string{"SETUP_TOKEN": "chosen"}))
	token, required := pp.setupToken()
	require.True(t, required)
	require.Equal(t, "chosen", token)
}

func TestSetupStaysOpenWhenTokenNotRequired(t *testing.T) {
	uaa := standInUAA(t)
	defer uaa.Close()
	for _, settings := range []map[string]string{
		{"SETUP_TOKEN_REQUIRED": "false", "SETUP_ALLOW_LOCAL_UAA": "true"},
		{"SETUP_TOKEN_REQUIRED": "false", "SETUP_TOKEN": "ignored", "SETUP_ALLOW_LOCAL_UAA": "true"},
	} {
		code, _ := shadowCode(t, setupRequest(t, settings, uaa.URL, nil))
		require.Equal(t, http.StatusBadRequest, code, "reaches the UAA check, not refused for a token")
	}
}

// The setup page learns only whether a token is needed, never the token.
func TestVersionReportsSetupTokenRequired(t *testing.T) {
	for _, tc := range []struct {
		settings map[string]string
		want     bool
	}{{nil, true}, {map[string]string{"SETUP_TOKEN_REQUIRED": "false"}, false}} {
		res, _, ctx, pp, db, mock := setupHTTPTest(setupMockReq("GET", "", nil))
		pp.env = env.NewVarSet(env.WithMapLookup(tc.settings))
		pp.Config.ConsoleConfig = &api.ConsoleConfig{AuthEndpointType: "remote"}
		mock.ExpectQuery(getDbVersion).WillReturnRows(sqlmock.NewRows([]string{"version_id"}).AddRow(1))

		require.NoError(t, pp.getVersions(ctx))
		db.Close()

		var body map[string]interface{}
		require.NoError(t, json.Unmarshal(res.Body.Bytes(), &body))
		got, _ := body["setup_token_required"].(bool)
		require.Equal(t, tc.want, got)
		if pp.generatedSetupToken != "" {
			require.NotContains(t, res.Body.String(), pp.generatedSetupToken, "the token is never sent")
		}
	}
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
	code, msg := shadowCode(t, setupRequest(t, map[string]string{"SETUP_TOKEN_REQUIRED": "false"}, uaa.URL, nil))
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

// The generated token goes to the server log, where the operator reads it.
func TestAnnounceSetupTokenLogsGeneratedToken(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	_, _, _, pp, db, _ := setupHTTPTest(setupMockReq("POST", "", nil))
	defer db.Close()
	pp.env = env.NewVarSet(env.WithMapLookup(nil))
	pp.announceSetupToken()
	token, _ := pp.setupToken()
	require.Contains(t, buf.String(), token)

	buf.Reset()
	pp2 := &portalProxy{env: env.NewVarSet(env.WithMapLookup(map[string]string{"SETUP_TOKEN": "chosen"}))}
	pp2.announceSetupToken()
	require.NotContains(t, buf.String(), "chosen", "a configured token is not echoed")
}
