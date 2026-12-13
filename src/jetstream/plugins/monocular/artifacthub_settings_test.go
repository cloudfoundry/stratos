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

// Artifact Hub requests verify TLS unless the setting turns it off.
func TestArtifactHubVerifiesTLSByDefault(t *testing.T) {
	for value, want := range map[string]bool{"": true, "true": true, "false": false} {
		if got := parseBoolSetting(value, true); got != want {
			t.Errorf("ARTIFACT_HUB_VERIFY_TLS=%q: got %v, want %v", value, got, want)
		}
	}
}
