package kubernetes

import (
	"net/url"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

type tlsProxy struct {
	api.PortalProxy
	vars      *env.VarSet
	endpoints []*api.CNSIRecord
}

func (p *tlsProxy) Env() *env.VarSet                          { return p.vars }
func (p *tlsProxy) ListEndpoints() ([]*api.CNSIRecord, error) { return p.endpoints, nil }

func newTLSSpec(vars map[string]string) *KubernetesSpecification {
	u, _ := url.Parse("https://k8s.example.com:6443")
	return &KubernetesSpecification{
		endpointType: "k8s",
		portalProxy: &tlsProxy{
			vars: env.NewVarSet(env.WithMapLookup(vars)),
			endpoints: []*api.CNSIRecord{{
				CNSIType: "k8s", APIEndpoint: u, SkipSSLValidation: false, CACert: "PEM",
			}},
		},
	}
}

func TestClusterTLSSkipsVerificationByDefault(t *testing.T) {
	skip, ca := newTLSSpec(nil).clusterTLS("https://k8s.example.com:6443")
	if !skip || len(ca) != 0 {
		t.Errorf("default = skip %v ca %q, want skip true and no CA", skip, ca)
	}
}

func TestClusterTLSHonoursEndpointWhenEnabled(t *testing.T) {
	spec := newTLSSpec(map[string]string{useEndpointTLSEnv: "true"})
	skip, ca := spec.clusterTLS("https://k8s.example.com:6443")
	if skip || string(ca) != "PEM" {
		t.Errorf("opt-in = skip %v ca %q, want skip false and the endpoint CA", skip, ca)
	}
	if skip, _ := spec.clusterTLS("https://other.example.com"); !skip {
		t.Error("an unmatched URL must keep skipping verification")
	}
}
