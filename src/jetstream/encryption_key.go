package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
)

const (
	// localEncryptionKeyFile is where a generated key is kept, beside the SQLite database.
	localEncryptionKeyFile = "console-encryption.key"
	// generateEncryptionKeySetting turns first-start key generation on or off (default on).
	generateEncryptionKeySetting = "ENCRYPTION_KEY_GENERATE"
)

// localEncryptionKey supplies a key when none is configured and the console
// keeps its data in a local SQLite file. A key file beside the database is
// used when present. A database with no key file is an install that ran with
// the previously published default key, so that key is kept (with a warning)
// rather than locking the install out of its stored tokens. Only a fresh data
// directory gets a newly generated random key, saved with owner-only access.
func localEncryptionKey(lookup *env.VarSet) ([]byte, error) {
	generate, err := parseBoolSetting(lookup.String(generateEncryptionKeySetting, "true"))
	if err != nil || !generate {
		return nil, errors.New("you must configure either an Encryption key or the Encryption key filename")
	}
	if !strings.EqualFold(lookup.String("DATABASE_PROVIDER", ""), datastore.SQLITE) || hasBoundDatabaseService(lookup) {
		return nil, errors.New("you must configure either an Encryption key or the Encryption key filename")
	}

	dir := lookup.String("SQLITE_DB_DIR", ".")
	keyPath := filepath.Join(dir, localEncryptionKeyFile)

	if data, err := os.ReadFile(keyPath); err == nil {
		key, err := hex.DecodeString(strings.TrimSpace(string(data)))
		if err != nil || len(key) != 32 {
			return nil, fmt.Errorf("the encryption key file %s is not a 64 character hex key", keyPath)
		}
		return key, nil
	} else if !os.IsNotExist(err) {
		return nil, err
	}

	if _, err := os.Stat(filepath.Join(dir, datastore.SQLiteDatabaseFile)); err == nil {
		slog.Warn("No ENCRYPTION_KEY is configured but an existing database was found; " +
			"continuing with the previously published default key so stored tokens stay readable. " +
			"That key is publicly known: set ENCRYPTION_KEY to a unique value " +
			"(openssl rand -hex 32), then disconnect and re-connect endpoints.")
		key, _ := hex.DecodeString(defaultEncryptionKey)
		return key, nil
	}

	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if err := os.WriteFile(keyPath, []byte(hex.EncodeToString(key)+"\n"), 0o600); err != nil {
		return nil, fmt.Errorf("unable to save the generated encryption key: %w", err)
	}
	slog.Info("Generated a new encryption key", "file", keyPath)
	return key, nil
}

// hasBoundDatabaseService reports whether VCAP_SERVICES lists any service; a
// bound service means the data outlives the local disk, so a generated key would not.
func hasBoundDatabaseService(lookup *env.VarSet) bool {
	raw, ok := lookup.Lookup("VCAP_SERVICES")
	if !ok || strings.TrimSpace(raw) == "" {
		return false
	}
	var services map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &services); err != nil {
		return true
	}
	return len(services) > 0
}

func parseBoolSetting(v string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "t", "true", "yes", "on":
		return true, nil
	case "0", "f", "false", "no", "off":
		return false, nil
	}
	return false, fmt.Errorf("invalid boolean %q", v)
}
