package dashboard

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestDashboardNamespaceDefaultAndOverride(t *testing.T) {
	if got := dashboardNamespace(env.NewVarSet()); got != "kubernetes-dashboard" {
		t.Fatalf("default = %q", got)
	}
	e := env.NewVarSet(env.WithMapLookup(map[string]string{"KUBERNETES_DASHBOARD_NAMESPACE": "tools"}))
	if got := dashboardNamespace(e); got != "tools" {
		t.Fatalf("override = %q", got)
	}
}

func TestBindingTargetsDashboardUser(t *testing.T) {
	good := `{"subjects":[{"kind":"ServiceAccount","name":"stratos-dashboard-user","namespace":"kubernetes-dashboard"}]}`
	other := `{"subjects":[{"kind":"ServiceAccount","name":"someone-else","namespace":"kubernetes-dashboard"}]}`
	if !bindingTargetsDashboardUser([]byte(good), "kubernetes-dashboard") {
		t.Fatal("matching binding must be accepted")
	}
	if bindingTargetsDashboardUser([]byte(other), "kubernetes-dashboard") || bindingTargetsDashboardUser([]byte(good), "elsewhere") {
		t.Fatal("foreign binding must be refused")
	}
}
