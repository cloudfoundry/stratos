package terminal

import (
	"encoding/json"
	"fmt"

	v1 "k8s.io/api/core/v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

const (
	// maxPodsEnv names the setting for how many terminal pods may exist in the
	// terminal namespace at once, across all users.
	maxPodsEnv = "KUBE_TERMINAL_MAX_PODS"
	// maxPodsPerUserEnv names the setting for how many terminal pods one user
	// may have at once.
	maxPodsPerUserEnv = "KUBE_TERMINAL_MAX_PODS_PER_USER"
	// resourcesEnv names the setting that holds the terminal container's
	// resource requests and limits as a JSON object in the Kubernetes
	// ResourceRequirements form, for example
	// {"requests":{"cpu":"50m","memory":"64Mi"},"limits":{"cpu":"500m","memory":"512Mi"}}.
	// Unset means the container has none.
	resourcesEnv = "KUBE_TERMINAL_RESOURCES"

	defaultMaxPods        int64 = 50
	defaultMaxPodsPerUser int64 = 5

	// stratosUserAnnotation records which user a terminal pod belongs to.
	stratosUserAnnotation = "stratos-user"
)

// podLimits are the caps on terminal pods.
type podLimits struct {
	maxPods        int64
	maxPodsPerUser int64
}

func loadPodLimits(e *env.VarSet) podLimits {
	return podLimits{
		maxPods:        e.Int(maxPodsEnv, defaultMaxPods),
		maxPodsPerUser: e.Int(maxPodsPerUserEnv, defaultMaxPodsPerUser),
	}
}

// checkPodLimits decides whether userID may start another terminal given the
// terminal pods that already exist. The error is shown to the user.
func checkPodLimits(existing []v1.Pod, userID string, l podLimits) error {
	if int64(len(existing)) >= l.maxPods {
		return fmt.Errorf("Too many Kubernetes Terminals are open on this console (limit %d), please try again later", l.maxPods)
	}
	mine := int64(0)
	for i := range existing {
		if existing[i].Annotations[stratosUserAnnotation] == userID {
			mine++
		}
	}
	if userID != "" && mine >= l.maxPodsPerUser {
		return fmt.Errorf("You already have %d Kubernetes Terminals open (limit %d), please close one first", mine, l.maxPodsPerUser)
	}
	return nil
}

// loadTerminalResources reads the container resources from the setting. Unset
// gives none; a value that does not parse is reported so the caller can log it
// and carry on without.
func loadTerminalResources(e *env.VarSet) (v1.ResourceRequirements, error) {
	value, ok := e.Lookup(resourcesEnv)
	if !ok || value == "" {
		return v1.ResourceRequirements{}, nil
	}
	var r v1.ResourceRequirements
	if err := json.Unmarshal([]byte(value), &r); err != nil {
		return v1.ResourceRequirements{}, fmt.Errorf("%s is not valid: %w", resourcesEnv, err)
	}
	return r, nil
}
