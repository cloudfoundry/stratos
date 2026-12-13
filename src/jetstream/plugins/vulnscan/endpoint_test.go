package vulnscan

import (
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
)

// stubProxy holds a CF endpoint, the viewer's token for it and the
// registered endpoints, and records refreshes and registrations.
type stubProxy struct {
	api.PortalProxy
	cf           api.CNSIRecord
	endpoints    []*api.CNSIRecord
	token        api.TokenRecord
	refreshes    int
	refreshFails bool
	admin        bool
	registered   []string // URLs stored by DoRegisterEndpoint
	system       []bool   // createSystemEndpoint of each registration
	tokenReads   int
}

func (p *stubProxy) GetSessionStringValue(*echo.Context, string) (string, error) {
	return "user-1", nil
}

func (p *stubProxy) ListEndpoints() ([]*api.CNSIRecord, error) { return p.endpoints, nil }

func (p *stubProxy) GetCNSITokenRecord(cnsiGUID, userGUID string) (api.TokenRecord, bool) {
	p.tokenReads++
	if cnsiGUID != p.cf.GUID || userGUID != "user-1" {
		return api.TokenRecord{}, false
	}
	return p.token, p.token.AuthToken != ""
}

func (p *stubProxy) RefreshOAuthToken(_ bool, cnsiGUID, userGUID, client, _, tokenEndpoint string) (api.TokenRecord, error) {
	p.refreshes++
	if p.refreshFails {
		return api.TokenRecord{}, errors.New("refresh token expired")
	}
	if cnsiGUID != p.cf.GUID || userGUID != "user-1" || client != p.cf.ClientId || tokenEndpoint != p.cf.TokenEndpoint {
		return api.TokenRecord{}, errors.New("refreshed with the wrong record")
	}
	p.token = api.TokenRecord{AuthToken: "fresh-token", TokenExpiry: time.Now().Add(time.Hour).Unix()}
	return p.token, nil
}

func (p *stubProxy) GetStratosAuthService() api.StratosAuth { return stubAuth{admin: p.admin} }

func (p *stubProxy) DoRegisterEndpoint(name, apiEndpoint string, skip bool, _, _, _ string, _ bool, _ string, system bool, ca string, fetchInfo api.InfoFunc) (api.CNSIRecord, error) {
	apiEndpoint = strings.TrimRight(apiEndpoint, "/")
	rec, _, err := fetchInfo(apiEndpoint, skip, ca)
	if err != nil {
		return api.CNSIRecord{}, err
	}
	p.registered = append(p.registered, apiEndpoint)
	p.system = append(p.system, system)
	rec.GUID = "scanner-guid"
	rec.Name = name
	return rec, nil
}

type stubAuth struct {
	api.StratosAuth
	admin bool
}

func (a stubAuth) GetUser(guid string) (*api.ConnectedUser, error) {
	return &api.ConnectedUser{GUID: guid, Admin: a.admin}, nil
}

// caPEM is the PEM of the test server's certificate, its only CA.
func caPEM(s *httptest.Server) string {
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: s.Certificate().Raw}))
}

func newProxy() *stubProxy {
	cfURL, _ := url.Parse("https://api.sys.example.com")
	return &stubProxy{
		cf: api.CNSIRecord{GUID: "cf", CNSIType: "cf", APIEndpoint: cfURL, ClientId: "cf",
			TokenEndpoint: "https://uaa.sys.example.com"},
		token: api.TokenRecord{AuthToken: "cf-token", RefreshToken: "cf-refresh",
			TokenExpiry: time.Now().Add(time.Hour).Unix()},
	}
}

// healthServer answers /healthz with 200 when healthy, and 404 everywhere
// otherwise.
func healthServer(t *testing.T, healthy bool) *httptest.Server {
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if healthy && r.URL.Path == "/healthz" && r.URL.RawQuery == "" {
			_, _ = io.WriteString(w, "ok")
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

func register(p *stubProxy, form url.Values) (*httptest.ResponseRecorder, error) {
	form.Set("endpoint_type", EndpointType)
	form.Set("cnsi_name", "lab scanner")
	req := httptest.NewRequest(http.MethodPost, "/register", strings.NewReader(form.Encode()))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationForm)
	rec := httptest.NewRecorder()
	return rec, (&Vulnscan{portalProxy: p}).Register(echo.New().NewContext(req, rec))
}

func httpStatus(t *testing.T, err error) int {
	t.Helper()
	var shadow api.ErrHTTPShadow
	if errors.As(err, &shadow) {
		return shadow.HTTPError.Code
	}
	var he *echo.HTTPError
	require.True(t, errors.As(err, &he), "want an HTTP error, got %v", err)
	return he.Code
}

func TestRegisterNeedsAdmin(t *testing.T) {
	s := newScanner(t, http.StatusOK)
	p := newProxy()
	_, err := register(p, url.Values{"api_endpoint": {s.URL}, "ca_cert": {caPEM(s.Server)}})
	require.Error(t, err)
	require.Equal(t, http.StatusForbidden, httpStatus(t, err))
	require.Empty(t, p.registered, "nothing stored")
	require.Zero(t, s.requests(), "the scanner is never contacted")

	p.admin = true
	rec, err := register(p, url.Values{"api_endpoint": {s.URL}, "ca_cert": {caPEM(s.Server)}})
	require.NoError(t, err)
	require.Equal(t, http.StatusCreated, rec.Code)
	require.Equal(t, []string{s.URL}, p.registered)
	require.Equal(t, []bool{true}, p.system, "a scanner is a system endpoint")
	var body api.CNSIRecord
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, EndpointType, body.CNSIType)
	require.Equal(t, s.URL, body.APIEndpoint.String())
	require.Equal(t, []string{"/healthz"}, s.paths)
}

// Calls to a scanner carry a viewer's CF token, so a plain HTTP scanner
// is refused at registration.
func TestRegisterRefusesPlainHTTP(t *testing.T) {
	s := newPlainScanner(t, http.StatusOK)
	p := newProxy()
	p.admin = true
	_, err := register(p, url.Values{"api_endpoint": {s.URL}})
	require.Error(t, err)
	require.Contains(t, err.Error(), "https")
	require.Empty(t, p.registered, "nothing stored")
	require.Zero(t, s.requests(), "the scanner is never contacted")
}

func TestRegisterProbesHealthz(t *testing.T) {
	s := healthServer(t, false)
	p := newProxy()
	p.admin = true
	u, _ := url.Parse(s.URL)
	withSecrets := "https://probe-user:probe-pass@" + u.Host + "?token=query-secret"

	_, err := register(p, url.Values{"api_endpoint": {withSecrets}, "ca_cert": {caPEM(s)}})
	require.Error(t, err)
	require.Contains(t, err.Error(), u.Host, "the error names the scanner's host")
	for _, secret := range []string{"probe-user", "probe-pass", "query-secret"} {
		require.NotContains(t, err.Error(), secret)
	}
	require.Empty(t, p.registered)

	// Untrusted certificate: refused too, and still without the secrets.
	ok := healthServer(t, true)
	u, _ = url.Parse(ok.URL)
	_, err = register(p, url.Values{"api_endpoint": {"https://probe-user:probe-pass@" + u.Host + "?token=query-secret"}})
	require.Error(t, err)
	for _, secret := range []string{"probe-user", "probe-pass", "query-secret"} {
		require.NotContains(t, err.Error(), secret)
	}
	require.Empty(t, p.registered)

	// With its CA the same scanner registers.
	_, err = register(p, url.Values{"api_endpoint": {ok.URL}, "ca_cert": {caPEM(ok)}})
	require.NoError(t, err)
	require.Equal(t, []string{ok.URL}, p.registered)
}

// Every call to a scanner carries a viewer's CF token, so a scanner is
// never registered without TLS verification.
func TestRegisterRefusesSkipTLS(t *testing.T) {
	s := newScanner(t, http.StatusOK)
	p := newProxy()
	p.admin = true
	for _, form := range []url.Values{
		{"api_endpoint": {s.URL}, "skip_ssl_validation": {"true"}},
		{"api_endpoint": {s.URL}, "skip_ssl_validation": {"true"}, "ca_cert": {caPEM(s.Server)}},
	} {
		_, err := register(p, form)
		require.Error(t, err)
		require.Equal(t, http.StatusBadRequest, httpStatus(t, err))
		var shadow api.ErrHTTPShadow
		require.True(t, errors.As(err, &shadow))
		require.Contains(t, shadow.UserFacingError, "verified TLS")
		require.Contains(t, shadow.UserFacingError, "CA certificate")
	}
	require.Empty(t, p.registered, "nothing stored")
	require.Zero(t, s.requests(), "the scanner is never contacted")
}

func TestConnectRefusedValidateAccepts(t *testing.T) {
	v := &Vulnscan{}
	_, _, err := v.Connect(nil, api.CNSIRecord{}, "user-1")
	require.Error(t, err)
	require.NoError(t, v.Validate("user-1", api.CNSIRecord{}, api.TokenRecord{}))
	require.Equal(t, EndpointType, v.GetType())
}
