package cfapppush

import (
	"net"
	"net/url"
	"testing"
)

func TestValidateCloneURL(t *testing.T) {
	lookupHost = func(host string) ([]net.IP, error) {
		switch host {
		case "internal.example.com":
			return []net.IP{net.ParseIP("10.1.2.3")}, nil
		case "rebinds.example.com":
			return []net.IP{net.ParseIP("127.0.0.1")}, nil
		}
		return []net.IP{net.ParseIP("93.184.216.34")}, nil
	}
	schemes := gitCloneSchemes(nil)

	for raw, ok := range map[string]bool{
		"https://github.com/org/repo.git":    true,
		"http://git.example.com/org/repo":    true,
		"https://internal.example.com/r.git": true,
		"file:///etc":                        false,
		"/etc/passwd":                        false,
		"ssh://git@github.com/org/repo":      false,
		"https://127.0.0.1/r.git":            false,
		"https://[::1]/r.git":                false,
		"https://localhost/r.git":            false,
		"https://169.254.169.254/latest":     false,
		"https://0.0.0.0/r.git":              false,
		"https://rebinds.example.com/r.git":  false,
		"https:///r.git":                     false,
	} {
		if err := validateCloneURL(raw, schemes); (err == nil) != ok {
			t.Errorf("validateCloneURL(%q) = %v, want ok=%v", raw, err, ok)
		}
	}
	if err := validateCloneURL("ssh://git@github.com/org/repo", []string{"https", "ssh"}); err != nil {
		t.Errorf("ssh was refused although allowed: %v", err)
	}
}

func TestCredentialsMayBeSentTo(t *testing.T) {
	for _, tc := range []struct {
		clone, endpoint string
		want            bool
	}{
		{"https://github.com/o/r", "api.github.com", true},
		{"https://evil.example.com/o/r", "api.github.com", false},
		{"https://ghe.example.com/o/r", "ghe.example.com", true},
		{"https://GHE.example.com/o/r", "ghe.example.com", true},
		{"https://github.com.evil.example/o/r", "api.github.com", false},
		{"https://github.com/o/r", "", false},
	} {
		u, _ := url.Parse(tc.clone)
		if got := credentialsMayBeSentTo(u, tc.endpoint); got != tc.want {
			t.Errorf("credentialsMayBeSentTo(%q, %q) = %v, want %v", tc.clone, tc.endpoint, got, tc.want)
		}
	}
}

func TestGitCloneSchemesDefault(t *testing.T) {
	if got := gitCloneSchemes(nil); len(got) != 2 || got[0] != "http" || got[1] != "https" {
		t.Errorf("default schemes: %v", got)
	}
	if got := gitCloneSchemes([]string{"https"}); len(got) != 1 {
		t.Errorf("configured schemes: %v", got)
	}
}

func TestVCSLimitsGitProtocols(t *testing.T) {
	v := GetVCS(withAllowedProtocols([]string{"http", "https"}))
	if v.allowedProtocols != "http:https" {
		t.Errorf("allowedProtocols = %q", v.allowedProtocols)
	}
}
