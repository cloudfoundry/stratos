package monocular

import "testing"

func TestParseBoolSetting(t *testing.T) {
	for value, want := range map[string]bool{"": false, "true": true, " TRUE ": true, "false": false, "junk": false} {
		if got := parseBoolSetting(value, false); got != want {
			t.Errorf("parseBoolSetting(%q, false) = %v, want %v", value, got, want)
		}
	}
	if !parseBoolSetting("", true) {
		t.Error("default true was not applied")
	}
}
