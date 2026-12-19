package terminal

import (
	"strings"
	"testing"

	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func podFor(user string) v1.Pod {
	return v1.Pod{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{stratosUserAnnotation: user}}}
}

func envOf(m map[string]string) *env.VarSet { return env.NewVarSet(env.WithMapLookup(m)) }

func TestPodLimitDefaults(t *testing.T) {
	l := loadPodLimits(envOf(nil))
	if l.maxPods != 50 || l.maxPodsPerUser != 5 {
		t.Fatalf("got %+v, want 50 and 5", l)
	}
}

func TestPodLimitSettings(t *testing.T) {
	l := loadPodLimits(envOf(map[string]string{maxPodsEnv: "7", maxPodsPerUserEnv: "2"}))
	if l.maxPods != 7 || l.maxPodsPerUser != 2 {
		t.Fatalf("got %+v, want 7 and 2", l)
	}
	// Not a positive whole number: the default applies
	l = loadPodLimits(envOf(map[string]string{maxPodsEnv: "0", maxPodsPerUserEnv: "many"}))
	if l.maxPods != 50 || l.maxPodsPerUser != 5 {
		t.Fatalf("got %+v, want the defaults", l)
	}
}

func TestCheckPodLimitsPerUser(t *testing.T) {
	l := podLimits{maxPods: 50, maxPodsPerUser: 2}
	existing := []v1.Pod{podFor("alice"), podFor("alice"), podFor("bob")}
	if err := checkPodLimits(existing, "alice", l); err == nil || !strings.Contains(err.Error(), "already have 2") {
		t.Fatalf("alice is at her limit, got %v", err)
	}
	if err := checkPodLimits(existing, "bob", l); err != nil {
		t.Fatalf("bob has room, got %v", err)
	}
}

func TestCheckPodLimitsTotal(t *testing.T) {
	l := podLimits{maxPods: 3, maxPodsPerUser: 5}
	existing := []v1.Pod{podFor("a"), podFor("b"), podFor("c")}
	if err := checkPodLimits(existing, "d", l); err == nil || !strings.Contains(err.Error(), "limit 3") {
		t.Fatalf("the console is at its limit, got %v", err)
	}
	if err := checkPodLimits(existing[:2], "d", l); err != nil {
		t.Fatalf("there is room, got %v", err)
	}
}

func TestTerminalResourcesFromSetting(t *testing.T) {
	r, err := loadTerminalResources(envOf(map[string]string{
		resourcesEnv: `{"requests":{"cpu":"50m","memory":"64Mi"},"limits":{"memory":"512Mi"}}`,
	}))
	if err != nil {
		t.Fatal(err)
	}
	if got := r.Requests.Cpu().MilliValue(); got != 50 {
		t.Errorf("cpu request = %dm, want 50m", got)
	}
	if got := r.Limits.Memory().Value(); got != 512<<20 {
		t.Errorf("memory limit = %d, want 512Mi", got)
	}
}

func TestTerminalResourcesUnsetAndInvalid(t *testing.T) {
	r, err := loadTerminalResources(envOf(nil))
	if err != nil || len(r.Requests) != 0 || len(r.Limits) != 0 {
		t.Fatalf("unset must give none, got %+v, %v", r, err)
	}
	if _, err := loadTerminalResources(envOf(map[string]string{resourcesEnv: "{not json"})); err == nil {
		t.Fatal("an invalid value must be reported")
	}
}

func TestResourceMetadataRecordsTheUser(t *testing.T) {
	var m metav1.ObjectMeta
	(&KubeTerminal{}).setResourceMetadata(&m, "sess", "alice")
	if m.Annotations[stratosUserAnnotation] != "alice" || m.Annotations[stratosSessionAnnotation] != "sess" {
		t.Fatalf("annotations = %v", m.Annotations)
	}
}
