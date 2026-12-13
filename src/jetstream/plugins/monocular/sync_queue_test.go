package monocular

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestSyncQueueSize(t *testing.T) {
	cases := map[string]int{"": 100, "250": 250, "0": 100, "-3": 100, "abc": 100}
	for in, want := range cases {
		vars := map[string]string{}
		if in != "" {
			vars[syncQueueSizeEnvVar] = in
		}
		if got := syncQueueSize(env.NewVarSet(env.WithMapLookup(vars))); got != want {
			t.Errorf("queue size for %q = %d, want %d", in, got, want)
		}
	}
}
