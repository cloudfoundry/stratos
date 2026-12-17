package kubernetes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/url"
	"strings"

	"github.com/labstack/echo/v5"
	"sigs.k8s.io/yaml"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chart/loader"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

type installRequest struct {
	Endpoint          string `json:"endpoint"`
	MonocularEndpoint string `json:"monocularEndpoint"`
	Name              string `json:"releaseName"`
	Namespace         string `json:"releaseNamespace"`
	Values            string `json:"values"`
	ChartURL          string `json:"chartUrl"`
	Chart             struct {
		Name       string `json:"chartName"`
		Repository string `json:"repo"`
		Version    string `json:"version"`
	} `json:"chart"`
}

type upgradeRequest struct {
	MonocularEndpoint string `json:"monocularEndpoint"`
	Values            string `json:"values"`
	ChartURL          string `json:"chartUrl"`
	Chart             struct {
		Name       string `json:"name"`
		Repository string `json:"repo"`
		Version    string `json:"version"`
	} `json:"chart"`
	RestartPods bool `json:"restartPods"`
}

// InstallRelease will install a Helm 3 release
func (c *KubernetesSpecification) InstallRelease(ec *echo.Context) error {
	bodyReader := ec.Request().Body
	buf := new(bytes.Buffer)
	if _, err := buf.ReadFrom(bodyReader); err != nil {
		return api.NewJetstreamUserErrorf("Could not read the request body: %v", err)
	}

	var params installRequest
	err := json.Unmarshal(buf.Bytes(), &params)
	if err != nil {
		return api.NewJetstreamUserErrorf("Could not get Create Release Parameters: %v+", err)
	}

	// Client must give us the download URL for the chart
	if len(params.ChartURL) == 0 {
		return api.NewJetstreamUserError("Client did not supply Chart download URL")
	}

	releaseSlot, err := acquireRender(c.portalProxy.Env())
	if err != nil {
		return err
	}
	defer releaseSlot()

	chart, err := c.loadChart(ec, params.ChartURL)
	if err != nil {
		return api.NewJetstreamErrorf("Could not load chart: %v+", err)
	}

	endpointGUID := params.Endpoint
	userGUID := ec.Get("user_id").(string)

	config, hc, err := c.GetHelmConfiguration(endpointGUID, userGUID, params.Namespace)
	if err != nil {
		return api.NewJetstreamUserErrorf("Could not get Helm Configuration for endpoint: %+v", err)
	}

	defer hc.Cleanup()

	userSuppliedValues := map[string]interface{}{}
	if err := yaml.Unmarshal([]byte(params.Values), &userSuppliedValues); err != nil {
		// Could not parse the user's values
		return api.NewJetstreamUserErrorf("Could not parse values: %+v", err)
	}

	// In Helm 3, the namespace must already exist
	kubeClient, _ := c.GetConfigForEndpointUser(endpointGUID, userGUID)
	clientset, _ := kubernetes.NewForConfig(kubeClient)
	coreclient := clientset.CoreV1()
	ctx := context.Background()
	_, err = coreclient.Namespaces().Get(ctx, params.Namespace, metav1.GetOptions{})
	if err != nil {
		return api.NewJetstreamErrorf("Namespace '%s' does not exist", params.Namespace)
	}

	// Check release name is valid and does not already exist
	statusAction := action.NewStatus(config)
	_, err = statusAction.Run(params.Name)
	if err == nil {
		return api.NewJetstreamUserError("A Release with that name already exists - please choose another")
	}

	install := action.NewInstall(config)
	install.ReleaseName = params.Name
	install.Namespace = params.Namespace

	installed, err := install.Run(chart, userSuppliedValues)
	if err != nil {
		return api.NewJetstreamUserErrorf("Error installing: %+v", err)
	}

	return ec.JSON(200, installed)
}

// Load the Helm chart for the given repository, name and version
func (c *KubernetesSpecification) loadChart(ec *echo.Context, downloadURL string) (*chart.Chart, error) {
	slog.Debug("loading the Helm chart", "url", downloadURL)

	target, err := url.Parse(downloadURL)
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Host == "" {
		return nil, fmt.Errorf("Invalid Chart download URL")
	}

	// The chart URLs sent to the browser carry no credentials. When the
	// chart is on a Helm repository the user can see, and that repository
	// was registered with credentials, they are put back here.
	if target.User == nil {
		if repos, err := c.portalProxy.ListVisibleEndpoints(ec); err == nil {
			target = withRepositoryCredentials(target, repos)
		} else {
			slog.Warn("could not list the endpoints to find chart repository credentials", "error", err)
		}
	}

	httpClient := c.portalProxy.GetGuardedHttpClient(false)
	resp, err := httpClient.Get(target.String())
	if err != nil {
		return nil, fmt.Errorf("Could not download Chart Archive: %s", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("Could not download Chart Archive: %s", resp.Status)
	}

	// A chart over the size limit fails to load instead of being read whole
	return loader.LoadArchive(limitedChartBody(resp.Body, maxChartBytes(c.portalProxy.Env())))
}

// withRepositoryCredentials returns target with the credentials of a
// registered Helm repository on the same scheme, host and port, when there
// is one with credentials. Among several, the repository whose address is
// the longest path prefix of the chart URL wins, then the lowest GUID.
func withRepositoryCredentials(target *url.URL, repos []*api.CNSIRecord) *url.URL {
	var best *api.CNSIRecord
	bestLen := -1
	for _, r := range repos {
		if r.CNSIType != "helm" || r.SubType != "repo" || r.APIEndpoint == nil || r.APIEndpoint.User == nil {
			continue
		}
		if r.APIEndpoint.Scheme != target.Scheme || !strings.EqualFold(r.APIEndpoint.Host, target.Host) {
			continue
		}
		prefix := strings.TrimSuffix(r.APIEndpoint.Path, "/")
		matched := -1
		if target.Path == prefix || strings.HasPrefix(target.Path, prefix+"/") {
			matched = len(prefix)
		}
		if best == nil || matched > bestLen || (matched == bestLen && r.GUID < best.GUID) {
			best, bestLen = r, matched
		}
	}
	if best == nil {
		return target
	}
	withUser := *target
	withUser.User = best.APIEndpoint.User
	return &withUser
}

// DeleteRelease will delete a release
func (c *KubernetesSpecification) DeleteRelease(ec *echo.Context) error {
	endpointGUID := ec.Param("endpoint")
	releaseName := ec.Param("name")
	namespace := ec.Param("namespace")

	userGUID := ec.Get("user_id").(string)

	config, hc, err := c.GetHelmConfiguration(endpointGUID, userGUID, namespace)
	if err != nil {
		return api.NewJetstreamErrorf("Could not get Helm Configuration for endpoint: %+v", err)
	}

	defer hc.Cleanup()

	uninstall := action.NewUninstall(config)
	deleteResponse, err := uninstall.Run(releaseName)
	if err != nil {
		return api.NewJetstreamError("Could not delete Helm Release")
	}

	return ec.JSON(200, deleteResponse)
}

// GetReleaseHistory will get the history for a release
func (c *KubernetesSpecification) GetReleaseHistory(ec *echo.Context) error {
	endpointGUID := ec.Param("endpoint")
	releaseName := ec.Param("name")
	namespace := ec.Param("namespace")

	userGUID := ec.Get("user_id").(string)

	config, hc, err := c.GetHelmConfiguration(endpointGUID, userGUID, namespace)
	if err != nil {
		return api.NewJetstreamErrorf("Could not get Helm Configuration for endpoint: %+v", err)
	}

	defer hc.Cleanup()

	history := action.NewHistory(config)
	historyResponse, err := history.Run(releaseName)
	if err != nil {
		return api.NewJetstreamError("Could not get history for the Helm Release")
	}

	return ec.JSON(200, historyResponse)
}

// UpgradeRelease will upgrade the specified release
func (c *KubernetesSpecification) UpgradeRelease(ec *echo.Context) error {
	endpointGUID := ec.Param("endpoint")
	releaseName := ec.Param("name")
	namespace := ec.Param("namespace")

	userGUID := ec.Get("user_id").(string)

	bodyReader := ec.Request().Body
	buf := new(bytes.Buffer)
	if _, err := buf.ReadFrom(bodyReader); err != nil {
		return api.NewJetstreamUserErrorf("Could not read the request body: %v", err)
	}

	var params upgradeRequest
	err := json.Unmarshal(buf.Bytes(), &params)
	if err != nil {
		return api.NewJetstreamErrorf("Could not get Upgrade Release Parameters: %+v", err)
	}

	// Client must give us the download URL for the chart
	if len(params.ChartURL) == 0 {
		return api.NewJetstreamErrorf("Client did not supply Chart download URL")
	}

	releaseSlot, err := acquireRender(c.portalProxy.Env())
	if err != nil {
		return err
	}
	defer releaseSlot()

	chart, err := c.loadChart(ec, params.ChartURL)
	if err != nil {
		return api.NewJetstreamErrorf("Could not load chart for upgrade: %+v", err)
	}

	config, hc, err := c.GetHelmConfiguration(endpointGUID, userGUID, namespace)
	if err != nil {
		return api.NewJetstreamErrorf("Could not get Helm Configuration for endpoint: %+v", err)
	}

	defer hc.Cleanup()

	userSuppliedValues := map[string]interface{}{}
	if err := yaml.Unmarshal([]byte(params.Values), &userSuppliedValues); err != nil {
		// Could not parse the user's values
		return api.NewJetstreamErrorf("Could not parse values: %+v", err)
	}

	upgrade := action.NewUpgrade(config)
	upgradeResponse, err := upgrade.Run(releaseName, chart, userSuppliedValues)
	if err != nil {
		return api.NewJetstreamErrorf("Could not upgrade Helm Release: %+v", err)
	}

	return ec.JSON(200, upgradeResponse)
}
