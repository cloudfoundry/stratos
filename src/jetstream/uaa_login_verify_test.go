package main

import (
	"net/http"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// The sign-in and refresh paths take a token from the UAA only when the UAA's
// own keys verify it.
func TestLoginAndRefreshRefuseATokenTheUAAKeysDoNotVerify(t *testing.T) {
	other := newKey(t)
	forged := signTestToken(t, jwt.SigningMethodRS256, other, mockUAAKeyID, mockUserClaims(time.Now().Add(time.Hour)))
	resp := jsonMust(api.UAAResponse{AccessToken: forged, RefreshToken: forged})

	req := setupMockReq("POST", "", map[string]string{"username": "admin", "password": "changeme"})
	_, _, ctx, pp, db, _ := setupHTTPTest(req)
	defer db.Close()
	mockUAA := setupMockServer(t, msRoute("/oauth/token"), msMethod("POST"), msStatus(http.StatusOK), msBody(resp))
	defer mockUAA.Close()

	pp.Config.ConsoleConfig = new(api.ConsoleConfig)
	pp.Config.ConsoleConfig.UAAEndpoint = mustParseURL(t, mockUAA.URL)
	pp.Config.ConsoleConfig.SkipSSLValidation = true
	pp.Config.ConsoleConfig.AuthEndpointType = string(api.Remote)
	require.NoError(t, pp.InitStratosAuthService(api.Remote))

	err := pp.StratosAuthService.Login(ctx)
	require.Error(t, err, "a token signed with a key the UAA does not publish must not log anyone in")

	// RefreshUAALogin and the CNSI-level login share the same check.
	require.Error(t, pp.RefreshUAALogin("admin", "changeme", false))
	_, _, err = func() (*api.UAAResponse, *api.JWTUserTokenInfo, error) {
		res, u, _, e := pp.FetchOAuth2Token(api.CNSIRecord{
			AuthorizationEndpoint: mockUAA.URL, SkipSSLValidation: true, ClientId: "c", ClientSecret: "s",
		}, ctx)
		return res, u, e
	}()
	require.Error(t, err)
}
