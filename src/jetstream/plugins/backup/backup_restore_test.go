package backup

import (
	"crypto/sha256"
	"encoding/json"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"golang.org/x/crypto/pbkdf2"
)

func TestEncryptDecryptPayloadRoundTrip(t *testing.T) {
	payload := &BackupContentPayload{
		Endpoints: []map[string]interface{}{{"name": "test-endpoint"}},
	}

	encrypted, err := encryptPayload(payload, "correct horse battery staple")
	if err != nil {
		t.Fatalf("encryptPayload failed: %v", err)
	}

	decrypted, err := decryptPayload(encrypted, "correct horse battery staple")
	if err != nil {
		t.Fatalf("decryptPayload failed: %v", err)
	}
	if !strings.Contains(*decrypted, "test-endpoint") {
		t.Fatalf("decrypted payload missing content: %s", *decrypted)
	}

	// AES-CFB is unauthenticated: a wrong password yields garbage rather
	// than an error (restore detects it at JSON parse)
	garbage, err := decryptPayload(encrypted, "wrong password")
	if err == nil && strings.Contains(*garbage, "test-endpoint") {
		t.Fatal("wrong password recovered the plaintext")
	}
}

func TestDecryptPayloadLegacyFormat(t *testing.T) {
	// Backups created before the PBKDF2 format: single-round SHA256 key,
	// no magic prefix
	payloadBytes, err := json.Marshal(&BackupContentPayload{
		Endpoints: []map[string]interface{}{{"name": "legacy-endpoint"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	secret, err := createHash("legacy password")
	if err != nil {
		t.Fatal(err)
	}
	legacy, err := crypto.EncryptToken(secret, string(payloadBytes))
	if err != nil {
		t.Fatal(err)
	}

	decrypted, err := decryptPayload(legacy, "legacy password")
	if err != nil {
		t.Fatalf("decryptPayload failed on legacy format: %v", err)
	}
	if !strings.Contains(*decrypted, "legacy-endpoint") {
		t.Fatalf("decrypted legacy payload missing content: %s", *decrypted)
	}
}

func TestEncryptedPayloadIsAuthenticated(t *testing.T) {
	encrypted, err := encryptPayload(&BackupContentPayload{
		Endpoints: []map[string]interface{}{{"name": "test-endpoint"}},
	}, "pw")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(encrypted), string(backupGCMMagic)) {
		t.Fatal("new backups should use the authenticated format")
	}
	if _, err := decryptPayload(encrypted, "wrong"); err == nil {
		t.Error("a wrong password must be an error")
	}
	tampered := append([]byte{}, encrypted...)
	tampered[len(tampered)-3] ^= 0x01
	if _, err := decryptPayload(tampered, "pw"); err == nil {
		t.Error("a changed backup must be an error")
	}
}

// Backups written in the earlier PBKDF2/CFB format must still restore.
func TestDecryptPayloadV2Format(t *testing.T) {
	payloadBytes, _ := json.Marshal(&BackupContentPayload{
		Endpoints: []map[string]interface{}{{"name": "v2-endpoint"}},
	})
	salt := []byte("0123456789abcdef")
	secret := pbkdf2.Key([]byte("pw"), salt, backupKDFIterations, 32, sha256.New)
	enc, err := crypto.EncryptToken(secret, string(payloadBytes))
	if err != nil {
		t.Fatal(err)
	}
	blob := append(append(append([]byte{}, backupKDFMagic...), salt...), enc...)
	got, err := decryptPayload(blob, "pw")
	if err != nil || !strings.Contains(*got, "v2-endpoint") {
		t.Fatalf("V2 backup did not restore: %v", err)
	}
}

func TestEndpointGUIDsValid(t *testing.T) {
	for _, ok := range []string{
		"6ba7b810-9dad-11d1-80b4-00c04fd430c8",
		"uIRJjuGNrhqYgAqALja7BCOS1gk", // from Stratos 4.4.0
	} {
		if !endpointGUIDsValid([]map[string]interface{}{{"guid": ok}}) {
			t.Errorf("%q should be accepted", ok)
		}
	}
	for _, bad := range []string{"../..", "", "a/b", "..", "a.b", `a\b`, "a\n", strings.Repeat("a", 37)} {
		if endpointGUIDsValid([]map[string]interface{}{{"guid": bad}}) {
			t.Errorf("%q should be refused", bad)
		}
	}
}

func TestParsePayloadTokenFieldNames(t *testing.T) {
	want := api.TokenRecord{TokenGUID: "t1", AuthToken: "auth", RefreshToken: "refresh", TokenExpiry: 7,
		Disconnected: true, AuthType: "HttpBasic", Metadata: "{}", SystemShared: true, LinkedGUID: "t2",
		Certificate: "cert", CertificateKey: "key"}
	current, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	for name, record := range map[string]string{
		"current": string(current),
		"4.4.0": `{"TokenGUID":"t1","AuthToken":"auth","RefreshToken":"refresh","TokenExpiry":7,"Disconnected":true,` +
			`"AuthType":"HttpBasic","Metadata":"{}","SystemShared":true,"LinkedGUID":"t2","Certificate":"cert","CertificateKey":"key"}`,
	} {
		payload, err := parsePayload(`{"Endpoints":[],"Tokens":[{"TokenRecord":` + record +
			`,"UserGUID":"u1","EndpointGUID":"e1","TokenType":"cnsi"}]}`)
		if err != nil || len(payload.Tokens) != 1 {
			t.Fatalf("%s: %v", name, err)
		}
		if got := payload.Tokens[0]; got.TokenRecord != want || got.UserGUID != "u1" || got.EndpointGUID != "e1" {
			t.Errorf("%s: got %+v", name, got)
		}
	}
}
