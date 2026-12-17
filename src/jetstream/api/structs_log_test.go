package api

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

func TestParamsLogWithoutSecrets(t *testing.T) {
	var buf bytes.Buffer
	l := slog.New(slog.NewTextHandler(&buf, nil))
	l.Info("x", "params", LoginToCNSIParams{CNSIGUID: "g1", Username: "u", Password: "pw-value"})
	l.Info("y", "params", &RegisterEndpointParams{CNSIName: "n", CNSIClientSecret: "client-secret-value", CACert: "pem-value"})
	out := buf.String()
	for _, secret := range []string{"pw-value", "client-secret-value", "pem-value"} {
		if strings.Contains(out, secret) {
			t.Fatalf("log line holds a secret: %s", out)
		}
	}
	if !strings.Contains(out, "g1") {
		t.Fatalf("endpoint guid missing: %s", out)
	}
}
