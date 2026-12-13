package stratosjobs

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestIntSettingUsesTheDefaultForValuesTooLarge(t *testing.T) {
	vars := env.NewVarSet(env.WithMapLookup(map[string]string{"OK": "42", "BIG": "9223372036854775807"}))
	if got := intSetting(vars, "OK", 7); got != 42 {
		t.Errorf("OK = %d, want 42", got)
	}
	for _, name := range []string{"BIG", "UNSET"} {
		if got := intSetting(vars, name, 7); got != 7 {
			t.Errorf("%s = %d, want the default 7", name, got)
		}
	}
}
