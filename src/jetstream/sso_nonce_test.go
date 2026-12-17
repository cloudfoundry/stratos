package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	sqlmock "gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
)

func TestSSORedirectStateDefaultsToOwnOrigin(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "https://stratos.example/pp/v1/auth/sso_login", nil)
	accept := []string{
		"https://stratos.example/",
		"https://STRATOS.example/endpoints?x=1",
		"http://stratos.example",
		"/endpoints",
		"logout",
	}
	reject := []string{
		"https://evil.example/",
		"https://stratos.example.evil.example/",
		"https://user@evil.example/",
		"//evil.example/",
		"/\\evil.example",
		"javascript:alert(1)",
		"ftp://stratos.example/",
		"evil",
	}
	for _, s := range accept {
		require.NoError(t, validateSSORedirectState(s, "", req), s)
	}
	for _, s := range reject {
		require.Error(t, validateSSORedirectState(s, "", req), s)
	}
	// An operator's allow-list still decides when one is set.
	require.NoError(t, validateSSORedirectState("https://other.example/", "https://other.example/*", req))
	require.Error(t, validateSSORedirectState("https://stratos.example/", "https://other.example/*", req))
}

func ssoCallbackContext(rawQuery, cookie string) (*portalProxy, func() []*http.Cookie, func() error) {
	req := httptest.NewRequest(http.MethodGet, "https://stratos.example/pp/v1/auth/sso_login_callback?"+rawQuery, nil)
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: ssoNonceCookie, Value: cookie})
	}
	res := httptest.NewRecorder()
	_, ctx := setupEchoContext(res, req)
	pp := &portalProxy{}
	return pp, func() []*http.Cookie { return res.Result().Cookies() }, func() error { return pp.checkSSONonce(ctx) }
}

func TestCheckSSONonce(t *testing.T) {
	q := func(vals ...string) string {
		v := url.Values{}
		for _, s := range vals {
			v.Add("state", s)
		}
		return v.Encode() + "&code=abc"
	}

	t.Run("matching nonce among the state values passes and is cleared", func(t *testing.T) {
		_, cookies, check := ssoCallbackContext(q("https://stratos.example/", "n0nce"), "n0nce")
		require.NoError(t, check())
		require.Equal(t, -1, cookies()[0].MaxAge, "the cookie is cleared")
	})
	t.Run("no cookie fails", func(t *testing.T) {
		_, _, check := ssoCallbackContext(q("https://stratos.example/", "n0nce"), "")
		require.Error(t, check())
	})
	t.Run("a different value fails", func(t *testing.T) {
		_, _, check := ssoCallbackContext(q("https://stratos.example/", "other"), "n0nce")
		require.Error(t, check())
	})
	t.Run("return state alone is not a nonce", func(t *testing.T) {
		_, _, check := ssoCallbackContext(q("https://stratos.example/"), "n0nce")
		require.Error(t, check())
	})
}

func TestStartSSONonceSetsHardenedCookie(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "https://stratos.example/pp/v1/auth/sso_login", nil)
	res := httptest.NewRecorder()
	_, ctx := setupEchoContext(res, req)
	pp := &portalProxy{}

	nonce, err := pp.startSSONonce(ctx)
	require.NoError(t, err)
	require.GreaterOrEqual(t, len(nonce), 32)
	set := res.Result().Cookies()
	require.Len(t, set, 1)
	require.Equal(t, nonce, set[0].Value)
	require.True(t, set[0].HttpOnly)
	require.Equal(t, http.SameSiteLaxMode, set[0].SameSite)
	require.True(t, strings.HasPrefix(set[0].Path, "/pp/"))
}

func startEndpointSSO(t *testing.T, ssoAllowed bool) (*httptest.ResponseRecorder, error) {
	t.Helper()
	req := setupMockReq("GET", "https://stratos.example/pp/v1/auth/sso_login_callback?guid="+mockCNSIGUID+"&state=https%3A%2F%2Fstratos.example%2F", nil)
	res, _, ctx, pp, db, mock := setupHTTPTest(req)
	t.Cleanup(func() { _ = db.Close() })
	mock.ExpectQuery(selectAnyFromCNSIs).
		WithArgs(mockCNSIGUID).
		WillReturnRows(sqlmock.NewRows(datastore.GetColumnNamesForCSNIs()).
			AddRow(mockCNSIGUID, "cf", "cf", mockAPIEndpoint, mockAuthEndpoint,
				mockAuthEndpoint, "", true, mockClientId, cipherClientSecret, ssoAllowed, "", "", "", ""))
	require.NoError(t, pp.setSessionValues(ctx, map[string]interface{}{"user_id": mockUserGUID}))
	return res, pp.ssoLoginToCNSI(ctx)
}

func TestEndpointSSOStartRequiresSSOAllowed(t *testing.T) {
	_, err := startEndpointSSO(t, false)
	require.Error(t, err)
}

func TestEndpointSSOStartSendsNonce(t *testing.T) {
	res, err := startEndpointSSO(t, true)
	require.NoError(t, err)
	require.Equal(t, http.StatusTemporaryRedirect, res.Code)
	loc, perr := url.Parse(res.Header().Get("Location"))
	require.NoError(t, perr)
	nonce := loc.Query().Get("state")
	require.NotEmpty(t, nonce, "the nonce travels as the OAuth state")
	cookies := res.Result().Cookies()
	require.Len(t, cookies, 1)
	require.Equal(t, nonce, cookies[0].Value)
}

func TestEndpointSSOCallbackRefusedWithoutNonce(t *testing.T) {
	req := setupMockReq("GET", "https://stratos.example/pp/v1/auth/sso_login_callback?guid="+mockCNSIGUID+"&state=https%3A%2F%2Fstratos.example%2F&code=abc", nil)
	_, _, ctx, pp, db, mock := setupHTTPTest(req)
	defer db.Close()
	mock.ExpectQuery(selectAnyFromCNSIs).
		WithArgs(mockCNSIGUID).
		WillReturnRows(sqlmock.NewRows(datastore.GetColumnNamesForCSNIs()).
			AddRow(mockCNSIGUID, "cf", "cf", mockAPIEndpoint, mockAuthEndpoint,
				mockAuthEndpoint, "", true, mockClientId, cipherClientSecret, true, "", "", "", ""))
	require.NoError(t, pp.setSessionValues(ctx, map[string]interface{}{"user_id": mockUserGUID}))

	require.Error(t, pp.ssoLoginToCNSI(ctx), "a code with no nonce is not exchanged")
}

// With SSO login off, the console's SSO callback does not exist.
func TestSSOCallbackIsNotFoundWhenSSOLoginIsOff(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "https://stratos.example/pp/v1/auth/sso_login_callback?state=https%3A%2F%2Fstratos.example%2F&code=abc", nil)
	_, ctx := setupEchoContext(httptest.NewRecorder(), req)

	pp := &portalProxy{}
	err := pp.ssoLoginToUAA(ctx)
	var shadow api.ErrHTTPShadow
	require.ErrorAs(t, err, &shadow)
	require.Equal(t, http.StatusNotFound, shadow.HTTPError.Code)

	// With SSO login on, the request goes on to the nonce check instead.
	pp.Config.SSOLogin = true
	err = pp.ssoLoginToUAA(ctx)
	if errors.As(err, &shadow) {
		require.NotEqual(t, http.StatusNotFound, shadow.HTTPError.Code)
	}
}
