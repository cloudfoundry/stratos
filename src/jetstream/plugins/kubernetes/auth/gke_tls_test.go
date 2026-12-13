package auth

import (
	"errors"
	"net/http"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

type gkeTLSProxy struct {
	api.PortalProxy
	skip []bool
}

type gkeFailingTransport struct{}

func (gkeFailingTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("no network in tests")
}

func (p *gkeTLSProxy) GetHttpClient(skipSSLValidation bool, caCert string) http.Client {
	p.skip = append(p.skip, skipSSLValidation)
	return http.Client{Transport: gkeFailingTransport{}}
}

// The Google token refresh always verifies TLS, whatever the cluster's
// Skip SSL setting is.
func TestRefreshGKETokenVerifiesTLS(t *testing.T) {
	p := &gkeTLSProxy{}
	c := &GKEKubeAuth{portalProxy: p}
	_, _ = c.refreshGKEToken("id", "secret", "refresh")
	if len(p.skip) != 1 || p.skip[0] {
		t.Errorf("GetHttpClient skip values = %v, want [false]", p.skip)
	}
}
