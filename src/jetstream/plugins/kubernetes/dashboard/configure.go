package dashboard

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"go.yaml.in/yaml/v4"
	rbacv1 "k8s.io/api/rbac/v1"
)

const dashboardInstallYAMLDownloadURL = "https://raw.githubusercontent.com/kubernetes/dashboard/v2.7.0/aio/deploy/recommended.yaml"

// Service Account definition - as per kube dashboard docs
const serviceAccountDefinition = `{
	"apiVersion": "v1",
	"kind": "ServiceAccount",
	"metadata": {
		"name": "stratos-dashboard-user",
		"namespace": "$NAMESPACE",
		"labels": {
			"stratos-role": "kubernetes-dashboard-user"
		}
	}
}`

// Token Secret for the Service Account. Kubernetes 1.24 and later no longer
// create one with the account, so Stratos asks for it; the token controller
// fills in the token and deletes the secret with the account.
const serviceAccountTokenDefinition = `{
	"apiVersion": "v1",
	"kind": "Secret",
	"type": "kubernetes.io/service-account-token",
	"metadata": {
		"name": "stratos-dashboard-user-token",
		"namespace": "$NAMESPACE",
		"labels": {
			"stratos-role": "kubernetes-dashboard-user"
		},
		"annotations": {
			"kubernetes.io/service-account.name": "stratos-dashboard-user"
		}
	}
}`

// Cluster Role Binding definition - as per kube dashboard docs
const clusterRoleBindingDefinition = `{
	"apiVersion": "rbac.authorization.k8s.io/v1",
	"kind": "ClusterRoleBinding",
	"metadata": {
		"name": "stratos-dashboard-user",
		"labels": {
			"stratos-role": "kubernetes-dashboard-user"
		}
	},
	"roleRef": {
		"apiGroup": "rbac.authorization.k8s.io",
		"kind": "ClusterRole",
		"name": "cluster-admin"
	},
	"subjects": [
		{
			"kind": "ServiceAccount",
			"name": "stratos-dashboard-user",
			"namespace": "$NAMESPACE"
		}
	]
}`

type apiVersionAndKind struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
}

// CreateServiceAccount will create a service account for accessing the Kubernetes Dashboard
func CreateServiceAccount(p api.PortalProxy, endpointGUID, userGUID string) error {
	slog.Debug("creating the Kubernetes dashboard service account", "endpoint", endpointGUID, "user", userGUID)

	svc, err := getKubeDashboardServiceInfo(p, endpointGUID, userGUID)
	if err != nil {
		return err
	}

	namespace := svc.Namespace
	target := fmt.Sprintf("api/v1/namespaces/%s/serviceaccounts", namespace)
	headers := make(http.Header, 0)
	headers.Set("Content-Type", "application/json")

	response, err := p.DoProxySingleRequest(endpointGUID, userGUID, "POST", target, headers,
		replaceNamespace(serviceAccountDefinition, namespace))
	if err != nil {
		return err
	}

	if response.StatusCode != 201 {
		return fmt.Errorf("Unable to create Service Account - unexpected response from API: %d", response.StatusCode)
	}

	target = fmt.Sprintf("api/v1/namespaces/%s/secrets", namespace)
	response, err = p.DoProxySingleRequest(endpointGUID, userGUID, "POST", target, headers,
		replaceNamespace(serviceAccountTokenDefinition, namespace))
	if err != nil {
		return err
	}

	if response.StatusCode != 201 {
		return fmt.Errorf("Unable to create Service Account token - unexpected response from API: %d", response.StatusCode)
	}

	target = "/apis/rbac.authorization.k8s.io/v1/clusterrolebindings"
	response, err = p.DoProxySingleRequest(endpointGUID, userGUID, "POST", target, headers,
		replaceNamespace(clusterRoleBindingDefinition, namespace))
	if err != nil {
		return err
	}

	if response.StatusCode != 201 {
		return fmt.Errorf("Unable to create Cluster Role Binding - unexpected response from API: %d", response.StatusCode)
	}

	return err
}

func replaceNamespace(definition, namespace string) []byte {
	updated := strings.ReplaceAll(definition, "$NAMESPACE", namespace)
	return []byte(updated)
}

// DeleteServiceAccount will delete the service account and cluster role
// binding that Stratos created. Both are addressed by their fixed names in the
// dashboard namespace, and the binding is removed only when it still points at
// that account.
func DeleteServiceAccount(p api.PortalProxy, endpointGUID, userGUID string) error {
	slog.Debug("deleting the Kubernetes dashboard service account", "endpoint", endpointGUID, "user", userGUID)

	namespace := dashboardNamespace(p.Env())
	svcAccount, err := getKubeDashboardServiceAccount(p, endpointGUID, userGUID, namespace, stratosServiceAccountSelector)
	if err != nil {
		return err
	}
	if svcAccount.Name != dashboardUserName || svcAccount.Namespace != namespace {
		return errors.New("Unexpected service account found for the Kubernetes dashboard - not deleting it")
	}

	msg := ""
	target := fmt.Sprintf("api/v1/namespaces/%s/serviceaccounts/%s", namespace, dashboardUserName)
	response, err := p.DoProxySingleRequest(endpointGUID, userGUID, "DELETE", target, nil, nil)
	msg = addErrorMessage(msg, "Unable to delete Service Account", response, err)

	target = fmt.Sprintf("apis/rbac.authorization.k8s.io/v1/clusterrolebindings/%s", dashboardUserName)
	response, err = p.DoProxySingleRequest(endpointGUID, userGUID, "GET", target, nil, nil)
	if err == nil && response.StatusCode == 200 && bindingTargetsDashboardUser(response.Response, namespace) {
		response, err = p.DoProxySingleRequest(endpointGUID, userGUID, "DELETE", target, nil, nil)
		msg = addErrorMessage(msg, "Unable to delete Cluster Role Binding", response, err)
	} else if err != nil || (response.StatusCode != 200 && response.StatusCode != 404) {
		msg = addErrorMessage(msg, "Unable to read Cluster Role Binding", response, err)
	}

	if len(msg) > 0 {
		return errors.New(msg)
	}

	return nil
}

// bindingTargetsDashboardUser reports whether a cluster role binding names
// the Stratos dashboard service account in the given namespace.
func bindingTargetsDashboardUser(data []byte, namespace string) bool {
	var crb rbacv1.ClusterRoleBinding
	if err := json.Unmarshal(data, &crb); err != nil {
		return false
	}
	for _, s := range crb.Subjects {
		if s.Kind == "ServiceAccount" && s.Name == dashboardUserName && s.Namespace == namespace {
			return true
		}
	}
	return false
}

func addErrorMessage(msg, prefix string, response *api.CNSIRequest, err error) string {
	errMsg := ""
	if err != nil {
		errMsg = fmt.Sprintf("%s - Error: %v", prefix, err.Error())
	} else if response.StatusCode != 200 {
		errMsg = fmt.Sprintf("%s - unexpected response from API: %d", prefix, response.StatusCode)
	}

	if len(errMsg) > 0 {
		if len(msg) > 0 {
			return fmt.Sprintf("%s. %s", msg, errMsg)
		}
		return errMsg
	}

	return msg
}

// InstallDashboard will install the dashboard into a Kubernetes cluster
func InstallDashboard(p api.PortalProxy, endpointGUID, userGUID string) error {
	// Download the Yaml for the dashboard
	kubeDashboardImage := p.Env().String("STRATOS_KUBERNETES_DASHBOARD_IMAGE", "")
	if len(kubeDashboardImage) == 0 {
		kubeDashboardImage = dashboardInstallYAMLDownloadURL
	}

	slog.Debug("installing the Kubernetes dashboard", "endpoint", endpointGUID, "user", userGUID, "url", kubeDashboardImage)

	http := p.GetHttpClient(false, "")
	resp, err := http.Get(kubeDashboardImage)
	if err != nil {
		return fmt.Errorf("Could not download YAML to install the dashboard: %+v", err)
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("Could not download YAML to install the dashboard: %s", resp.Status)
	}

	defer func() { _ = resp.Body.Close() }()

	// Read the entire body
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("Could not read YAML to install the dashboard: %s", err.Error())
	}

	loader, err := yaml.NewLoader(bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("Could not parse YAML during dashboard installation %s", err.Error())
	}
	for {
		var t interface{}
		if err := loader.Load(&t); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return fmt.Errorf("Could not parse YAML during dashboard installation %s", err.Error())
		}

		jsonDoc, err := YAMLToJSONWithLabel(t)
		if err != nil {
			return fmt.Errorf("Could not convert YAML to JSON during dashboard installation %s", err.Error())
		}

		info := &apiVersionAndKind{}
		if err := json.Unmarshal(jsonDoc, info); err != nil {
			return fmt.Errorf("Could not parse YAML during dashboard installation %s", err.Error())
		}

		// Now create the resource
		var api, resource string
		if info.APIVersion != "v1" {
			api = fmt.Sprintf("apis/%s", info.APIVersion)
		} else {
			api = fmt.Sprintf("api/%s", info.APIVersion)
		}

		if isClusterAPI(info.Kind) {
			if info.Kind == "Namespace" {
				resource = "api/v1/namespaces"
			} else {
				resource = fmt.Sprintf("%s/%ss", api, strings.ToLower(info.Kind))
			}
		} else {
			resource = fmt.Sprintf("%s/namespaces/kubernetes-dashboard/%ss", api, strings.ToLower(info.Kind))
		}

		response, err := p.DoProxySingleRequest(endpointGUID, userGUID, "POST", resource, nil, jsonDoc)
		if err != nil {
			return err
		}

		if response.StatusCode != 201 {
			// Don't fail if creation of a cluster-level resoures fails beacuse it already exists
			if response.StatusCode != 409 || !isClusterAPI(info.Kind) {
				return fmt.Errorf("Unable to delete %s - unexpected response from API: %d", info.Kind, response.StatusCode)
			}
		}
	}

	return nil
}

func isClusterAPI(api string) bool {
	return strings.HasPrefix(api, "Cluster") || api == "Namespace"
}

// DeleteDashboard will delete the dashboard from Kubernetes cluster
func DeleteDashboard(p api.PortalProxy, endpointGUID, userGUID string) error {
	slog.Debug("deleting the Kubernetes dashboard", "endpoint", endpointGUID, "user", userGUID)

	// Delete the service
	svc, err := getKubeDashboardServiceInfo(p, endpointGUID, userGUID)
	if err == nil {
		svcTarget := fmt.Sprintf("api/v1/namespaces/%s/services/%s", svc.Namespace, svc.ServiceName)
		// Don't wory if this fails, it will get deleted when the namespace is deleted
		// We delete it here specifically so we know that it has gone since this is what we use
		// to determine if the Dashboard is installed
		_, _ = p.DoProxySingleRequest(endpointGUID, userGUID, "DELETE", svcTarget, nil, nil)
	}

	// Delete the service account. Best effort, as above: the namespace delete
	// below removes it anyway.
	_ = DeleteServiceAccount(p, endpointGUID, userGUID)

	// Delete the namespace 'kubernetes-dashboard'
	// Only the namespace Stratos installs into is ever deleted.
	if dashboardNamespace(p.Env()) == defaultDashboardNamespace {
		target := "api/v1/namespaces/kubernetes-dashboard?propagationPolicy=Background"
		_, err = p.DoProxySingleRequest(endpointGUID, userGUID, "DELETE", target, nil, nil)
		if err != nil {
			return err
		}
	}

	// The namespace delete leaves the cluster-wide role and binding the
	// install made. Delete only the ones Stratos labelled when it installed
	// them: one that already existed was kept by the install and is not ours.
	// Best effort, like the deletes above.
	for _, kind := range []string{"clusterrolebindings", "clusterroles"} {
		target := fmt.Sprintf("apis/rbac.authorization.k8s.io/v1/%s?labelSelector=%s", kind, stratosInstalledSelector)
		_, _ = p.DoProxySingleRequest(endpointGUID, userGUID, "DELETE", target, nil, nil)
	}

	return nil
}
