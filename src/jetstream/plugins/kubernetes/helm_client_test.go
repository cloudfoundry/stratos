package kubernetes

import (
	"testing"
	"time"

	"helm.sh/helm/v4/pkg/action"
	"helm.sh/helm/v4/pkg/kube"
)

// Helm refuses to run with no wait strategy, and stops waiting for a hook
// after 30 seconds with no timeout. Both only show on a cluster.
func TestHelmActionsWaitForHooks(t *testing.T) {
	config := action.NewConfiguration()
	install, upgrade, uninstall := newHelmInstall(config, "web", "ns"), newHelmUpgrade(config), newHelmUninstall(config)
	for name, got := range map[string]struct {
		strategy kube.WaitStrategy
		timeout  time.Duration
	}{
		"install":   {install.WaitStrategy, install.Timeout},
		"upgrade":   {upgrade.WaitStrategy, upgrade.Timeout},
		"uninstall": {uninstall.WaitStrategy, uninstall.Timeout},
	} {
		if got.strategy != kube.HookOnlyStrategy || got.timeout != time.Hour {
			t.Errorf("%s: strategy %q, timeout %s", name, got.strategy, got.timeout)
		}
	}
	if install.ReleaseName != "web" || install.Namespace != "ns" {
		t.Errorf("install: %s in %s", install.ReleaseName, install.Namespace)
	}
	// New releases use client-side apply; an upgrade keeps the release's way
	if install.ServerSideApply || upgrade.ServerSideApply != "auto" {
		t.Errorf("server-side apply: install %t, upgrade %q", install.ServerSideApply, upgrade.ServerSideApply)
	}
}
