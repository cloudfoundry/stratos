package kubernetes

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/discovery"
	diskcached "k8s.io/client-go/discovery/cached/disk"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"

	restclient "k8s.io/client-go/rest"

	"helm.sh/helm/v4/pkg/action"
	"helm.sh/helm/v4/pkg/kube"
	"helm.sh/helm/v4/pkg/storage"
	"helm.sh/helm/v4/pkg/storage/driver"

	// Import the OIDC auth plugin
	_ "k8s.io/client-go/plugin/pkg/client/auth/oidc"
)

// HelmConfiguration stores any resources that need to be cleaned up after use
type HelmConfiguration struct {
	Folder string
}

// Cleanup any resources associated with the Helm configuration
func (f *HelmConfiguration) Cleanup() {
	if len(f.Folder) > 0 {
		_ = os.RemoveAll(f.Folder)
	}
}

// The Helm API we use is not thead safe, so use a lock to make sure only one call at a time
var lock sync.Mutex

// GetHelmConfiguration - gets a Helm client for using it as a client library
func (c *KubernetesSpecification) GetHelmConfiguration(endpointGUID, userID, namespace string) (*action.Configuration, *HelmConfiguration, error) {
	// Need to get a config object for the target endpoint
	var p = c.portalProxy

	hc := &HelmConfiguration{}

	cnsiRecord, err := p.GetCNSIRecord(endpointGUID)
	if err != nil {
		return nil, hc, errors.New("Helm: Can not get endpoint record")
	}

	tokenRecord, ok := p.GetCNSITokenRecord(endpointGUID, userID)
	if !ok {
		return nil, hc, errors.New("Helm: Can not get user token for endpoint")
	}

	lock.Lock()
	defer lock.Unlock()

	kubeconfigcontents, err := c.GetKubeConfigForEndpointRecord(&cnsiRecord, tokenRecord, namespace)
	if err != nil {
		slog.Error("could not get the kubeconfig for the endpoint", "endpoint", endpointGUID, "user", userID, "namespace", namespace, "error", err)
		return nil, hc, errors.New("Can not get Kubernetes config for specified endpoint")
	}

	// TODO: Some auth schemes needs to have the token refreshed - so we should do that first
	// to ensure it is valid when we use it subsequently

	// The folder backs the discovery cache; without it the Helm client would
	// cache into the working directory, so this is fatal rather than ignorable
	hc.Folder, err = os.MkdirTemp("", "helm-client-")
	if err != nil {
		const msg = "unable to create the temporary folder for the Helm client"
		slog.Error(msg, "endpoint", endpointGUID, "user", userID, "error", err)
		return nil, hc, fmt.Errorf("%s: %w", msg, err)
	}

	rcg, err := newJetStreamRCGetter([]byte(kubeconfigcontents), hc.Folder, namespace)
	if err != nil {
		const msg = "unable to build the Kubernetes client config for the Helm client"
		slog.Error(msg, "endpoint", endpointGUID, "user", userID, "namespace", namespace, "error", err)
		return nil, hc, fmt.Errorf("%s: %w", msg, err)
	}

	kc := kube.New(rcg)

	clientset, err := kc.Factory.KubernetesClientSet()
	if err != nil {
		return nil, hc, err
	}

	d := driver.NewSecrets(boundedSecrets{
		SecretInterface: clientset.CoreV1().Secrets(namespace),
		maxBytes:        maxReleaseBytes(p.Env()),
	})

	actionConfig := action.NewConfiguration()
	actionConfig.RESTClientGetter = rcg
	actionConfig.KubeClient = kc
	actionConfig.Releases = storage.Init(d)

	return actionConfig, hc, nil
}

// Helm waits for the hooks of a chart, not for its other resources. It refuses
// to run with no strategy set, and gives a hook 30 seconds with no timeout set,
// too short for a database migration.
const (
	helmWaitStrategy = kube.HookOnlyStrategy
	helmHookTimeout  = time.Hour
)

func newHelmInstall(config *action.Configuration, name, namespace string) *action.Install {
	install := action.NewInstall(config)
	install.ReleaseName = name
	install.Namespace = namespace
	install.WaitStrategy = helmWaitStrategy
	install.Timeout = helmHookTimeout
	// Helm 4 defaults to server-side apply. With it, an upgrade fails once
	// somebody has scaled a deployment by hand, and Stratos cannot force one.
	install.ServerSideApply = false
	return install
}

func newHelmUpgrade(config *action.Configuration) *action.Upgrade {
	upgrade := action.NewUpgrade(config)
	upgrade.WaitStrategy = helmWaitStrategy
	upgrade.Timeout = helmHookTimeout
	return upgrade
}

func newHelmUninstall(config *action.Configuration) *action.Uninstall {
	uninstall := action.NewUninstall(config)
	uninstall.WaitStrategy = helmWaitStrategy
	uninstall.Timeout = helmHookTimeout
	return uninstall
}

type jetStreamRestClientGetter struct {
	clientConfig clientcmd.ClientConfig
	tempFolder   string
}

func newJetStreamRCGetter(kubeconfig []byte, tempFolder string, namespace string) (*jetStreamRestClientGetter, error) {

	// A nil clientConfig here would panic later in ToRESTConfig, so the error
	// has to reach the caller
	clientConfig, err := clientcmd.NewClientConfigFromBytes(kubeconfig)
	if err != nil {
		return nil, err
	}

	f := &jetStreamRestClientGetter{
		clientConfig: clientConfig,
		tempFolder:   tempFolder,
	}
	return f, nil
}

// ToRESTConfig returns restconfig
func (f *jetStreamRestClientGetter) ToRESTConfig() (*restclient.Config, error) {
	config, err := f.clientConfig.ClientConfig()
	if err != nil {
		return nil, err
	}
	// Keep this user's OIDC tokens out of client-go's process-wide provider cache
	if err := isolateOIDCProvider(config); err != nil {
		return nil, err
	}
	return config, nil
}

// ToRawKubeConfigLoader binds config flag values to config overrides
// Returns an interactive clientConfig if the password flag is enabled,
// or a non-interactive clientConfig otherwise.
func (f *jetStreamRestClientGetter) ToRawKubeConfigLoader() clientcmd.ClientConfig {
	return f.clientConfig
}

// ToDiscoveryClient returns discovery client
func (f *jetStreamRestClientGetter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) {
	config, err := f.ToRESTConfig()
	if err != nil {
		return nil, err
	}

	// The more groups you have, the more discovery requests you need to make.
	// given 25 groups (our groups + a few custom resources) with one-ish version each, discovery needs to make 50 requests
	// double it just so we don't end up here again for a while.  This config is only used for discovery.
	config.Burst = 100

	httpCacheDir := f.tempFolder
	discoveryCacheDir := f.tempFolder
	return diskcached.NewCachedDiscoveryClientForConfig(config, discoveryCacheDir, httpCacheDir, time.Duration(10*time.Minute))
}

// ToRESTMapper returns a mapper.
func (f *jetStreamRestClientGetter) ToRESTMapper() (meta.RESTMapper, error) {
	discoveryClient, err := f.ToDiscoveryClient()
	if err != nil {
		return nil, err
	}

	mapper := restmapper.NewDeferredDiscoveryRESTMapper(discoveryClient)
	expander := restmapper.NewShortcutExpander(mapper, discoveryClient, func(resource string) {})
	return expander, nil
}
