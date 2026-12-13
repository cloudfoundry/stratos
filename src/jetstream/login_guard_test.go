package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
)

func TestLoginRateLimiterLimitsPerClientAndWindow(t *testing.T) {
	l := newLoginRateLimiter(3, time.Minute)
	now := time.Now()
	for i := 0; i < 3; i++ {
		require.True(t, l.allow("10.0.0.1", now), "attempt %d is within the limit", i+1)
	}
	require.False(t, l.allow("10.0.0.1", now), "fourth attempt is refused")
	require.True(t, l.allow("10.0.0.2", now), "another client has its own count")
	require.True(t, l.allow("10.0.0.1", now.Add(time.Minute)), "a new window starts afresh")
}

func TestLoginRateLimitSettingsDefaultAndOverride(t *testing.T) {
	pc, err := loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"SESSION_STORE_SECRET": "x",
	})))
	require.NoError(t, err)
	require.Equal(t, defaultLoginRateLimitAttempts, pc.LoginRateLimitAttempts)
	require.Equal(t, defaultLoginRateLimitWindowInSecs, pc.LoginRateLimitWindowInSecs)

	pc, err = loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"SESSION_STORE_SECRET":            "x",
		"LOGIN_RATE_LIMIT_ATTEMPTS":       "3",
		"LOGIN_RATE_LIMIT_WINDOW_IN_SECS": "5",
	})))
	require.NoError(t, err)
	require.Equal(t, 3, pc.LoginRateLimitAttempts)
	require.Equal(t, 5, pc.LoginRateLimitWindowInSecs)
}

func TestIsCrossSiteRequest(t *testing.T) {
	cases := []struct {
		name    string
		headers map[string]string
		allowed []string
		want    bool
	}{
		{"no headers (non-browser client)", nil, nil, false},
		{"same origin", map[string]string{"Origin": "https://stratos.example"}, nil, false},
		{"other origin", map[string]string{"Origin": "https://evil.example"}, nil, true},
		{"other origin that is allowed", map[string]string{"Origin": "https://dev.example"}, []string{"https://dev.example"}, false},
		{"opaque origin", map[string]string{"Origin": "null"}, nil, true},
		{"fetch metadata says cross-site", map[string]string{"Sec-Fetch-Site": "cross-site"}, nil, true},
		{"fetch metadata says same-origin", map[string]string{"Sec-Fetch-Site": "same-origin"}, nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "https://stratos.example/pp/v1/auth/login/uaa", nil)
			for k, v := range tc.headers {
				r.Header.Set(k, v)
			}
			require.Equal(t, tc.want, isCrossSiteRequest(r, tc.allowed))
		})
	}
}

func TestBurnPasswordCheckAlwaysFails(t *testing.T) {
	require.Error(t, crypto.BurnPasswordCheck("anything"))
}

// A refused UAA login tells the caller one fixed thing; UAA's own wording
// (which can say an account is locked) stays in the log.
func TestLoginToUAAHidesUAADescription(t *testing.T) {
	req := setupMockReq("POST", "", map[string]string{"username": "admin", "password": "wrong"})
	_, _, ctx, pp, db, _ := setupHTTPTest(req)
	defer db.Close()

	uaa := setupMockServer(t,
		msRoute("/oauth/token"),
		msMethod("POST"),
		msStatus(http.StatusUnauthorized),
		msBody(`{"error":"unauthorized","error_description":"Your account is locked"}`))
	defer uaa.Close()
	u, _ := url.Parse(uaa.URL)
	pp.Config.ConsoleConfig.UAAEndpoint = u

	_, err := pp.loginToUAA(ctx)

	var shadow api.ErrHTTPShadow
	require.ErrorAs(t, err, &shadow)
	require.Equal(t, http.StatusUnauthorized, shadow.HTTPError.Code)
	require.Equal(t, uaaLoginRefusedMessage, shadow.UserFacingError)
}
