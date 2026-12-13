package main

import (
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
)

func keyLookup(m map[string]string) *env.VarSet {
	return env.NewVarSet(env.WithMapLookup(m))
}

func TestLocalEncryptionKeyGeneratesOnFreshDir(t *testing.T) {
	dir := t.TempDir()
	l := keyLookup(map[string]string{"DATABASE_PROVIDER": "sqlite", "SQLITE_DB_DIR": dir})
	k1, err := getEncryptionKey(api.PortalConfig{}, l)
	if err != nil || len(k1) != 32 {
		t.Fatalf("want 32 byte key, got %d, %v", len(k1), err)
	}
	if hex.EncodeToString(k1) == defaultEncryptionKey {
		t.Fatal("generated key must not be the published default")
	}
	k2, _ := getEncryptionKey(api.PortalConfig{}, l)
	if hex.EncodeToString(k1) != hex.EncodeToString(k2) {
		t.Fatal("second start must reuse the saved key")
	}
	if st, _ := os.Stat(filepath.Join(dir, localEncryptionKeyFile)); st.Mode().Perm() != 0o600 {
		t.Fatalf("key file mode %v", st.Mode())
	}
}

func TestLocalEncryptionKeyKeepsDefaultForExistingDatabase(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, datastore.SQLiteDatabaseFile), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	k, err := getEncryptionKey(api.PortalConfig{}, keyLookup(map[string]string{"DATABASE_PROVIDER": "sqlite", "SQLITE_DB_DIR": dir}))
	if err != nil || hex.EncodeToString(k) != hex.EncodeToString(mustHex(defaultEncryptionKey)) {
		t.Fatalf("existing install must keep the old key: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, localEncryptionKeyFile)); err == nil {
		t.Fatal("must not write a new key beside an existing database")
	}
}

func TestLocalEncryptionKeyNotGeneratedWhenDisabledOrNotSQLite(t *testing.T) {
	dir := t.TempDir()
	for _, m := range []map[string]string{
		{"DATABASE_PROVIDER": "sqlite", "SQLITE_DB_DIR": dir, "ENCRYPTION_KEY_GENERATE": "false"},
		{"DATABASE_PROVIDER": "pgsql", "SQLITE_DB_DIR": dir},
		{"DATABASE_PROVIDER": "sqlite", "SQLITE_DB_DIR": dir, "VCAP_SERVICES": `{"p-mysql":[{}]}`},
	} {
		if _, err := getEncryptionKey(api.PortalConfig{}, keyLookup(m)); err == nil {
			t.Fatalf("expected an error for %v", m)
		}
	}
}

func TestConfiguredDefaultKeyStillAccepted(t *testing.T) {
	k, err := getEncryptionKey(api.PortalConfig{EncryptionKey: defaultEncryptionKey}, keyLookup(nil))
	if err != nil || len(k) != 32 {
		t.Fatalf("configured default key must keep working: %v", err)
	}
}

func mustHex(s string) []byte { b, _ := hex.DecodeString(s); return b }
