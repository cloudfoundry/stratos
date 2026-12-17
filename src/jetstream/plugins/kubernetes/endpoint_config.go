package kubernetes

import (
	"errors"
	"fmt"
	"log/slog"

	restclient "k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// GetConfigForEndpoint gets a config for the Kubernetes go-client for the specified endpoint
// No endpoint record is given, so the server certificate is verified with the system trust store.
func (c *KubernetesSpecification) GetConfigForEndpoint(masterURL string, token api.TokenRecord) (*restclient.Config, error) {
	return c.getConfigForEndpoint(masterURL, nil, token)
}

// GetConfigForEndpointRecord is GetConfigForEndpoint for a registered endpoint:
// the endpoint's own Skip SSL and CA settings apply.
func (c *KubernetesSpecification) GetConfigForEndpointRecord(cnsi *api.CNSIRecord, token api.TokenRecord) (*restclient.Config, error) {
	return c.getConfigForEndpoint(cnsi.APIEndpoint.String(), cnsi, token)
}

func (c *KubernetesSpecification) getConfigForEndpoint(masterURL string, cnsi *api.CNSIRecord, token api.TokenRecord) (*restclient.Config, error) {
	config, err := clientcmd.BuildConfigFromKubeconfigGetter(masterURL, func() (*clientcmdapi.Config, error) {
		return c.getKubeConfigForEndpoint(masterURL, cnsi, token, "")
	})
	if err != nil {
		return nil, err
	}
	if err := isolateOIDCProvider(config); err != nil {
		return nil, err
	}
	return config, nil
}

// GetConfigForEndpointUser gets a kube config for the endpoint ID and user ID
func (c *KubernetesSpecification) GetConfigForEndpointUser(endpointID, userID string) (*restclient.Config, error) {

	var p = c.portalProxy
	cnsiRecord, err := p.GetCNSIRecord(endpointID)
	if err != nil {
		return nil, errors.New("Could not get endpoint information")
	}

	// Get token for this users
	tokenRec, ok := p.GetCNSITokenRecord(endpointID, userID)
	if !ok {
		return nil, errors.New("Could not get token")
	}

	return c.GetConfigForEndpointRecord(&cnsiRecord, tokenRec)
}

func (c *KubernetesSpecification) GetKubeConfigForEndpointUser(endpointID, userID string) (string, error) {

	var p = c.portalProxy
	cnsiRecord, err := p.GetCNSIRecord(endpointID)
	if err != nil {
		return "", errors.New("Could not get endpoint information")
	}

	// Get token for this users
	tokenRec, ok := p.GetCNSITokenRecord(endpointID, userID)
	if !ok {
		return "", errors.New("Could not get token")
	}

	return c.GetKubeConfigForEndpointRecord(&cnsiRecord, tokenRec, "")
}

// useEndpointTLSEnv controls whether each registered endpoint's own Skip SSL
// and CA settings are used when building a client config (Helm, dashboard,
// terminal). The default (true) verifies the server certificate unless the
// endpoint was registered with Skip SSL. Setting it to false restores the
// earlier behaviour of skipping verification for every cluster.
const useEndpointTLSEnv = "KUBERNETES_USE_ENDPOINT_TLS"

// clusterTLS returns the TLS settings for a cluster. They come from the
// endpoint record in use, never from another endpoint at the same address.
// With no record the system trust store verifies the server.
func (c *KubernetesSpecification) clusterTLS(cnsi *api.CNSIRecord) (skip bool, caData []byte) {
	if !c.portalProxy.Env().Bool(useEndpointTLSEnv, true) {
		return true, nil
	}
	if cnsi == nil {
		return false, nil
	}
	return cnsi.SkipSSLValidation, []byte(cnsi.CACert)
}

func (c *KubernetesSpecification) getKubeConfigForEndpoint(masterURL string, cnsi *api.CNSIRecord, token api.TokenRecord, namespace string) (*clientcmdapi.Config, error) {

	name := "cluster-0"

	// Create a config

	// Initialize a new config
	context := clientcmdapi.NewContext()
	context.Cluster = name
	context.AuthInfo = name
	if len(namespace) > 0 {
		context.Namespace = namespace
	}

	// Configure the cluster
	cluster := clientcmdapi.NewCluster()
	cluster.Server = masterURL

	cluster.InsecureSkipTLSVerify, cluster.CertificateAuthorityData = c.clusterTLS(cnsi)

	// Configure auth information
	authInfo := clientcmdapi.NewAuthInfo()
	err := c.addAuthInfoForEndpoint(authInfo, token)

	config := clientcmdapi.NewConfig()
	config.Clusters[name] = cluster
	config.Contexts[name] = context
	config.AuthInfos[name] = authInfo
	config.CurrentContext = context.Cluster

	return config, err
}

// GetKubeConfigForEndpoint gets a Kube Config file contents for the specified endpoint
// No endpoint record is given, so the server certificate is verified with the system trust store.
func (c *KubernetesSpecification) GetKubeConfigForEndpoint(masterURL string, token api.TokenRecord, namespace string) (string, error) {
	return c.kubeConfigString(masterURL, nil, token, namespace)
}

// GetKubeConfigForEndpointRecord is GetKubeConfigForEndpoint for a registered
// endpoint: the endpoint's own Skip SSL and CA settings apply.
func (c *KubernetesSpecification) GetKubeConfigForEndpointRecord(cnsi *api.CNSIRecord, token api.TokenRecord, namespace string) (string, error) {
	return c.kubeConfigString(cnsi.APIEndpoint.String(), cnsi, token, namespace)
}

func (c *KubernetesSpecification) kubeConfigString(masterURL string, cnsi *api.CNSIRecord, token api.TokenRecord, namespace string) (string, error) {

	config, err := c.getKubeConfigForEndpoint(masterURL, cnsi, token, namespace)
	if err != nil {
		return "", err
	}

	kconfig, err := clientcmd.Write(*config)
	if err != nil {
		return "", err
	}

	return string(kconfig), nil
}

func (c *KubernetesSpecification) addAuthInfoForEndpoint(info *clientcmdapi.AuthInfo, tokenRec api.TokenRecord) error {

	slog.Debug("adding the auth info for a Kubernetes endpoint", "authType", tokenRec.AuthType, "token", tokenRec.TokenGUID)
	var authProvider = c.GetAuthProvider(tokenRec.AuthType)
	if authProvider == nil {
		return fmt.Errorf("Unsupported auth type: %s", tokenRec.AuthType)
	}

	return authProvider.AddAuthInfo(info, tokenRec)
}
