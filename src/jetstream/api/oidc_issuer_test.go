package api

import "testing"

func TestValidateOIDCIssuerURL(t *testing.T) {
	for raw, ok := range map[string]bool{
		"https://login.example.com":          true,
		"https://login.example.com/realms/x": true,
		"https://10.1.2.3:8443/dex":          true,
		"http://login.example.com":           false,
		"https://localhost/dex":              false,
		"https://127.0.0.1/dex":              false,
		"https://[::1]/dex":                  false,
		"https://169.254.169.254/latest":     false,
		"https://0.0.0.0/":                   false,
		"https://user:pw@login.example.com/": false,
		"https://login.example.com/?x=1":     false,
		"https://":                           false,
		"":                                   false,
	} {
		if err := ValidateOIDCIssuerURL(raw); (err == nil) != ok {
			t.Errorf("ValidateOIDCIssuerURL(%q) = %v, want ok=%v", raw, err, ok)
		}
	}
}
