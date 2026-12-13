package dashboard

import (
	"net/http"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// clusterFake is a PortalProxy whose DoProxySingleRequest answers from a
// table keyed by "METHOD path" and records each request. Any other method
// panics: the code under test must not need them.
type clusterFake struct {
	api.PortalProxy
	answers map[string]string
	calls   []string
	bodies  map[string]string
}

// Env has no settings, so every lookup uses its default.
func (f *clusterFake) Env() *env.VarSet { return env.NewVarSet() }

func (f *clusterFake) DoProxySingleRequest(_, _, method, url string, _ http.Header, body []byte) (*api.CNSIRequest, error) {
	key := method + " " + strings.TrimPrefix(url, "/")
	f.calls = append(f.calls, key)
	if f.bodies == nil {
		f.bodies = map[string]string{}
	}
	f.bodies[key] = string(body)
	if answer, ok := f.answers[key]; ok {
		status := 200
		if method == "POST" {
			status = 201
		}
		return &api.CNSIRequest{StatusCode: status, Response: []byte(answer)}, nil
	}
	return &api.CNSIRequest{StatusCode: 404}, nil
}

const dashboardServiceList = `{"items":[{"metadata":{"name":"kubernetes-dashboard","namespace":"kubernetes-dashboard"},"spec":{"ports":[{"port":443}]}}]}`

func TestCreateServiceAccountAlsoCreatesItsToken(t *testing.T) {
	f := &clusterFake{answers: map[string]string{
		"GET api/v1/namespaces/kubernetes-dashboard/services?labelSelector=app%3Dkubernetes-dashboard": dashboardServiceList,
		"POST api/v1/namespaces/kubernetes-dashboard/serviceaccounts":                                  `{}`,
		"POST api/v1/namespaces/kubernetes-dashboard/secrets":                                          `{}`,
		"POST apis/rbac.authorization.k8s.io/v1/clusterrolebindings":                                   `{}`,
	}}
	if err := CreateServiceAccount(f, "kube", "user"); err != nil {
		t.Fatalf("CreateServiceAccount: %v", err)
	}
	body, ok := f.bodies["POST api/v1/namespaces/kubernetes-dashboard/secrets"]
	if !ok {
		t.Fatalf("no token secret created; calls %q", f.calls)
	}
	for _, want := range []string{`"kubernetes.io/service-account-token"`, `"kubernetes.io/service-account.name": "stratos-dashboard-user"`, `"namespace": "kubernetes-dashboard"`} {
		if !strings.Contains(body, want) {
			t.Fatalf("token secret lacks %s:\n%s", want, body)
		}
	}
}

func TestSecretTokenFoundWithoutTheAccountSecretsList(t *testing.T) {
	sa := &v1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "stratos-dashboard-user", Namespace: "kubernetes-dashboard"}}
	f := &clusterFake{answers: map[string]string{
		// The first matching secret has no token yet (an older cluster's
		// automatic one, or one the controller has not filled in).
		"GET api/v1/namespaces/kubernetes-dashboard/secrets": `{"items":[
			{"metadata":{"name":"other","annotations":{"kubernetes.io/service-account.name":"default"}},"data":{"token":"bm9wZQ=="}},
			{"metadata":{"name":"empty","annotations":{"kubernetes.io/service-account.name":"stratos-dashboard-user"}},"data":{}},
			{"metadata":{"name":"stratos-dashboard-user-token","annotations":{"kubernetes.io/service-account.name":"stratos-dashboard-user"}},"data":{"token":"dG9r"}}]}`,
	}}
	token, err := getKubeDashboardSecretToken(f, "kube", "user", sa)
	if err != nil || token != "tok" {
		t.Fatalf("token = %q, err = %v; want tok", token, err)
	}
}

func TestDeleteDashboardRemovesTheClusterRBACItInstalled(t *testing.T) {
	f := &clusterFake{answers: map[string]string{
		"GET api/v1/namespaces/kubernetes-dashboard/services?labelSelector=app%3Dkubernetes-dashboard": dashboardServiceList,
	}}
	if err := DeleteDashboard(f, "kube", "user"); err != nil {
		t.Fatalf("DeleteDashboard: %v", err)
	}
	for _, want := range []string{
		"DELETE apis/rbac.authorization.k8s.io/v1/clusterrolebindings?labelSelector=stratos-role%3Dkubernetes-dashboard",
		"DELETE apis/rbac.authorization.k8s.io/v1/clusterroles?labelSelector=stratos-role%3Dkubernetes-dashboard",
	} {
		found := false
		for _, c := range f.calls {
			found = found || c == want
		}
		if !found {
			t.Fatalf("missing %q; calls %q", want, f.calls)
		}
	}
}
