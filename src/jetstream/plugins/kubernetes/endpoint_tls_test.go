package kubernetes

import (
	"net/url"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

type tlsProxy struct {
	api.PortalProxy
	vars *env.VarSet
}

func (p *tlsProxy) Env() *env.VarSet { return p.vars }

func newTLSSpec(vars map[string]string) *KubernetesSpecification {
	return &KubernetesSpecification{
		endpointType: "k8s",
		portalProxy:  &tlsProxy{vars: env.NewVarSet(env.WithMapLookup(vars))},
	}
}

func record(guid string, skip bool, ca string) *api.CNSIRecord {
	u, _ := url.Parse("https://k8s.example.com:6443")
	return &api.CNSIRecord{GUID: guid, CNSIType: "k8s", APIEndpoint: u, SkipSSLValidation: skip, CACert: ca}
}

func TestClusterTLSVerifiesWithEndpointSettingsByDefault(t *testing.T) {
	skip, ca := newTLSSpec(nil).clusterTLS(record("a", false, "PEM"))
	if skip || string(ca) != "PEM" {
		t.Errorf("default = skip %v ca %q, want skip false and the endpoint CA", skip, ca)
	}
}

func TestClusterTLSWithoutEndpointUsesSystemTrust(t *testing.T) {
	if skip, ca := newTLSSpec(nil).clusterTLS(nil); skip || len(ca) != 0 {
		t.Errorf("no endpoint = skip %v ca %q, want verify with no extra CA", skip, ca)
	}
}

func TestClusterTLSSkipsForEndpointWithSkipSSL(t *testing.T) {
	if skip, _ := newTLSSpec(nil).clusterTLS(record("a", true, "")); !skip {
		t.Error("an endpoint registered with Skip SSL must skip verification")
	}
}

func TestClusterTLSCanBeTurnedOff(t *testing.T) {
	spec := newTLSSpec(map[string]string{useEndpointTLSEnv: "false"})
	skip, ca := spec.clusterTLS(record("a", false, "PEM"))
	if !skip || len(ca) != 0 {
		t.Errorf("opt-out = skip %v ca %q, want skip true and no CA", skip, ca)
	}
}

// Two endpoints at one address keep their own settings, whichever is used or
// registered first.
func TestKubeConfigUsesTheEndpointInUse(t *testing.T) {
	skipping := record("shared", true, "")
	verifying := record("personal", false, "PEM-B")
	spec := newTLSSpec(nil)
	for _, order := range [][]*api.CNSIRecord{{skipping, verifying}, {verifying, skipping}} {
		for _, ep := range order {
			// The auth type is unsupported here; the cluster entry is built regardless.
			cfg, _ := spec.getKubeConfigForEndpoint(ep.APIEndpoint.String(), ep, api.TokenRecord{}, "")
			cluster := cfg.Clusters["cluster-0"]
			if cluster.InsecureSkipTLSVerify != ep.SkipSSLValidation || string(cluster.CertificateAuthorityData) != ep.CACert {
				t.Errorf("%s: got skip %v ca %q, want skip %v ca %q", ep.GUID, cluster.InsecureSkipTLSVerify,
					cluster.CertificateAuthorityData, ep.SkipSSLValidation, ep.CACert)
			}
		}
	}
}
