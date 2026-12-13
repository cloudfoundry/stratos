package dashboard

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/labstack/echo/v5"

	v1 "k8s.io/api/core/v1"
)

const (
	kubeDashSessionGroup       = "kubernetes-dashboard"
	kubeDashSessionEndpointID  = "kubeDashSessionEndpointID"
	kubeDashSessionNamespace   = "kubeDashSessionNamespace"
	kubeDashSessionScheme      = "kubeDashSessionScheme"
	kubeDashSessionServiceName = "kubeDashSessionServiceName"
	kubeDashSessionToken       = "kubeDashSessionToken"

	defaultFlushInterval = 200 * time.Millisecond

	// dashboardNamespaceSetting names the namespace the dashboard must be in.
	dashboardNamespaceSetting = "KUBERNETES_DASHBOARD_NAMESPACE"
	// defaultDashboardNamespace is where the dashboard installs itself.
	defaultDashboardNamespace = "kubernetes-dashboard"
	// dashboardUserName is the fixed name of the account and binding Stratos creates.
	dashboardUserName = "stratos-dashboard-user"
)

// dashboardNamespace is the only namespace searched for the dashboard and
// its service account; objects with matching labels elsewhere are ignored.
func dashboardNamespace(e *env.VarSet) string {
	if ns := strings.TrimSpace(e.String(dashboardNamespaceSetting, "")); ns != "" {
		return ns
	}
	return defaultDashboardNamespace
}

// ServiceInfo represents the information for the Dashboard Service
// that we need to proxy the service
type ServiceInfo struct {
	Namespace        string `json:"namespace"`
	ServiceName      string `json:"name"`
	Scheme           string `json:"scheme"`
	StratosInstalled bool   `json:"-"`
}

// StatusResponse is the response from the dashboard status check
type StatusResponse struct {
	Endpoint         string             `json:"guid"`
	Installed        bool               `json:"installed"`
	StratosInstalled bool               `json:"stratosInstalled"`
	Running          bool               `json:"running"`
	Pod              *v1.Pod            `json:"pod"`
	Version          string             `json:"version"`
	Service          *ServiceInfo       `json:"service"`
	HasToken         bool               `json:"tokenExists"`
	ServiceAccont    *v1.ServiceAccount `json:"serviceAccount"`
	Token            string             `json:"-"`
}

// Determine if the specified Kube endpoint has the dashboard installed and ready
func getKubeDashboardPod(p api.PortalProxy, cnsiGUID, userGUID, namespace, labelSelector string) (*v1.Pod, error) {
	slog.Debug("fetching the Kubernetes dashboard pod", "endpoint", cnsiGUID, "user", userGUID, "labelSelector", labelSelector)

	response, err := p.DoProxySingleRequest(cnsiGUID, userGUID, "GET", fmt.Sprintf("/api/v1/namespaces/%s/pods?labelSelector=%s", namespace, labelSelector), nil, nil)
	if err != nil || response.StatusCode != 200 {
		return nil, errors.New("Could not fetch pod list")
	}

	ok, list, _ := tryDecodePodList(response.Response)
	if !ok {
		return nil, errors.New("Kube dashboard not installed - could not decode pod list")
	}

	if len(list.Items) == 0 {
		return nil, errors.New("Kube dashboard not installed")
	}

	// Should just be one pod
	if len(list.Items) > 1 {
		return nil, errors.New("More than one Kubernetes Dashboard installation found")
	}

	pod := list.Items[0]
	return &pod, nil
}

// Get the service for the kubernetes dashboard
func getKubeDashboardService(p api.PortalProxy, cnsiGUID, userGUID, namespace, labelSelector string) (ServiceInfo, error) {
	slog.Debug("fetching the Kubernetes dashboard service", "endpoint", cnsiGUID, "user", userGUID, "labelSelector", labelSelector)

	info := ServiceInfo{}
	response, err := p.DoProxySingleRequest(cnsiGUID, userGUID, "GET", fmt.Sprintf("/api/v1/namespaces/%s/services?labelSelector=%s", namespace, labelSelector), nil, nil)
	if err != nil || response.StatusCode != 200 {
		return info, errors.New("Could not fetch service list")
	}

	ok, list, _ := tryDecodeServiceList(response.Response)
	if !ok {
		return info, errors.New("Kube dashboard not installed - could not decode service list")
	}

	if len(list.Items) == 0 {
		return info, errors.New("Kube dashboard not installed")
	}

	// Should just be one pod
	if len(list.Items) != 1 {
		return info, errors.New("Kube dashboard not installed - too many pods")
	}

	svc := list.Items[0]
	if svc.Namespace != namespace {
		return info, errors.New("Kube dashboard not installed in the expected namespace")
	}
	info.Namespace = svc.Namespace
	info.ServiceName = svc.Name
	info.Scheme = "http"

	if len(svc.Spec.Ports) > 0 {
		port := svc.Spec.Ports[0].Port
		if port == 443 {
			info.Scheme = "https"
		}
	}

	// Check the labels on the service
	info.StratosInstalled = hasAnnotation(svc.Labels, "stratos-role", "kubernetes-dashboard")

	return info, nil
}

func getKubeDashboardServiceInfo(p api.PortalProxy, endpointGUID, userGUID string) (ServiceInfo, error) {
	namespace := dashboardNamespace(p.Env())
	svc, err := getKubeDashboardService(p, endpointGUID, userGUID, namespace, "app%3Dkubernetes-dashboard")
	if err != nil {
		svc, err = getKubeDashboardService(p, endpointGUID, userGUID, namespace, "k8s-app%3Dkubernetes-dashboard")
	}
	return svc, err
}

// Get the service account for the kubernetes dashboard
func getKubeDashboardServiceAccount(p api.PortalProxy, cnsiGUID, userGUID, namespace, labelSelector string) (*v1.ServiceAccount, error) {
	slog.Debug("fetching the Kubernetes dashboard service account", "endpoint", cnsiGUID, "user", userGUID, "labelSelector", labelSelector)

	response, err := p.DoProxySingleRequest(cnsiGUID, userGUID, "GET", fmt.Sprintf("/api/v1/namespaces/%s/serviceaccounts?labelSelector=%s", namespace, labelSelector), nil, nil)
	if err != nil || response.StatusCode != 200 {
		return nil, errors.New("Could not fetch service account list")
	}

	ok, list, _ := tryDecodeServiceAccountList(response.Response)
	if !ok {
		return nil, errors.New("Could not find service account for Kubernetes dashboard")
	}

	if len(list.Items) == 0 {
		return nil, errors.New("Could not find service account for Kubernetes dashboard")
	}

	// Should just be one pod
	if len(list.Items) != 1 {
		return nil, errors.New("Could not find service account for Kubernetes dashboard - too may accounts")
	}

	svcAccount := list.Items[0]
	return &svcAccount, nil
}

// Get the service account for the kubernetes dashboard
func getKubeDashboardSecretToken(p api.PortalProxy, cnsiGUID, userGUID string, sa *v1.ServiceAccount) (string, error) {
	slog.Debug("fetching the Kubernetes dashboard service account token", "endpoint", cnsiGUID, "user", userGUID, "serviceAccount", sa.Name)

	namespace := sa.Namespace

	// Find the token Secret among the namespace's secrets by its annotation.
	// The account's own list of secrets is not used: Kubernetes 1.24 and
	// later leave it empty.
	apiURL := fmt.Sprintf("/api/v1/namespaces/%s/secrets", namespace)
	response, err := p.DoProxySingleRequest(cnsiGUID, userGUID, "GET", apiURL, nil, nil)
	if err != nil || response.StatusCode != 200 {
		return "", errors.New("Could not find secrets for Kubernetes dashboard")
	}

	ok, secrets, _ := tryDecodeSecrets(response.Response)
	if !ok {
		return "", errors.New("Could not find secrets for Kubernetes dashboard")
	}

	// A cluster older than 1.24 also made a secret with the account, so there
	// can be two; take the first that holds a token.
	found := false
	for _, secret := range secrets.Items {
		if hasAnnotation(secret.Annotations, "kubernetes.io/service-account.name", sa.Name) {
			found = true
			if token := secret.Data["token"]; len(token) > 0 {
				return string(token), nil
			}
		}
	}

	if found {
		return "", errors.New("Could not find token in the data for the Service Account Secret")
	}
	return "", errors.New("Could not find token for the Service Account")
}

// Check string map for the given (key, value) pair
// Used to check if an annotation with the specified value if present on a resource
func hasAnnotation(annotations map[string]string, key, value string) bool {
	for k, v := range annotations {
		if k == key && v == value {
			return true
		}
	}
	return false
}

func tryDecodePodList(data []byte) (bool, v1.PodList, error) {
	var pods v1.PodList

	err := json.Unmarshal(data, &pods)
	if err != nil {
		return false, pods, err
	}
	return true, pods, err
}

func tryDecodeServiceList(data []byte) (bool, v1.ServiceList, error) {
	var svcs v1.ServiceList

	err := json.Unmarshal(data, &svcs)
	if err != nil {
		return false, svcs, err
	}
	return true, svcs, err
}

func tryDecodeServiceAccountList(data []byte) (bool, v1.ServiceAccountList, error) {
	var svcAccounts v1.ServiceAccountList

	err := json.Unmarshal(data, &svcAccounts)
	if err != nil {
		return false, svcAccounts, err
	}
	return true, svcAccounts, err
}

func tryDecodeSecrets(data []byte) (bool, v1.SecretList, error) {
	var secrets v1.SecretList

	err := json.Unmarshal(data, &secrets)
	if err != nil {
		return false, secrets, err
	}
	return true, secrets, err
}

// Send an error page that will get loaded into the IFRAME and the onload handler will detect
// it and show a Stratos error message
func sendErrorPage(c *echo.Context, msg string) error {
	html := fmt.Sprintf("<html><body><stratos-error>%s</stratos-error></body></html>", msg)
	_, err := c.Response().Write([]byte(html))
	return err
}
