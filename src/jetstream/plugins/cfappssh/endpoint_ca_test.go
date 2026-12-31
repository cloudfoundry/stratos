package cfappssh

import (
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
)

// sshTestProxy serves one endpoint. Its HTTP client trusts the test server,
// as the shared client does for an endpoint with a CA certificate.
type sshTestProxy struct {
	api.PortalProxy
	cnsi    api.CNSIRecord
	client  http.Client
	gotSkip bool
	gotCA   string
}

type sshTestPlugin struct{ api.EndpointPlugin }

func (sshTestPlugin) Info(string, bool, string) (api.CNSIRecord, interface{}, error) {
	return api.CNSIRecord{}, api.EndpointInfo{V2Info: api.V2Info{
		AppSSHEndpoint:    "127.0.0.1:1", // nothing listens here
		AppSSHOauthCLient: "ssh-proxy",
	}}, nil
}

func (p *sshTestProxy) GetCNSIRecord(string) (api.CNSIRecord, error) { return p.cnsi, nil }

func (p *sshTestProxy) GetEndpointTypeSpec(string) (api.EndpointPlugin, error) {
	return sshTestPlugin{}, nil
}

func (p *sshTestProxy) RefreshOAuthToken(bool, string, string, string, string, string) (api.TokenRecord, error) {
	return api.TokenRecord{AuthToken: "token"}, nil
}

func (p *sshTestProxy) GetHttpClient(skipSSLValidation bool, caCert string) http.Client {
	p.gotSkip, p.gotCA = skipSSLValidation, caCert
	return p.client
}

// Both requests before the SSH connection (the process lookup and the one-time
// code) use the endpoint's own CA certificate. Without it App SSH failed for
// every endpoint whose certificate the system does not know.
func TestAppSSHUsesTheEndpointCA(t *testing.T) {
	var paths []string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		if r.Header.Get("Authorization") != "Bearer token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/oauth/authorize" {
			http.Redirect(w, r, "/must-not-be-followed?code=abc", http.StatusFound)
			return
		}
		_, _ = w.Write([]byte(`{"resources":[{"guid":"process","type":"web"}]}`))
	}))
	defer srv.Close()
	ca := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))

	apiURL, err := url.Parse(srv.URL)
	require.NoError(t, err)
	proxy := &sshTestProxy{
		cnsi:   api.CNSIRecord{GUID: "cf", APIEndpoint: apiURL, TokenEndpoint: srv.URL, CACert: ca},
		client: *srv.Client(),
	}

	e := echo.New()
	c := e.NewContext(httptest.NewRequest(http.MethodGet, "/", nil), httptest.NewRecorder())
	c.SetPathValues(echo.PathValues{
		{Name: "cnsiGuid", Value: "cf"}, {Name: "appGuid", Value: "app"}, {Name: "appInstance", Value: "0"},
	})
	c.Set("user_id", "user")

	err = (&CFAppSSH{portalProxy: proxy}).appSSH(c)

	require.ErrorContains(t, err, "Failed to dial", "only the SSH connection itself may fail here")
	require.Equal(t, []string{"/v3/apps/app/processes", "/oauth/authorize"}, paths)
	require.Equal(t, ca, proxy.gotCA)
	require.False(t, proxy.gotSkip)
}
