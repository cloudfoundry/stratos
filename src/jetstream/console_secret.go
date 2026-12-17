package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/console_config"
)

const (
	// consoleClientSecretName is the setting that holds the console's UAA
	// client secret.
	consoleClientSecretName = "CONSOLE_CLIENT_SECRET"
	// sealedSecretPrefix marks a stored setting that is encrypted with
	// ENCRYPTION_KEY. A value without it is a legacy plaintext value.
	sealedSecretPrefix = "enc1:"
)

// sealSecret encrypts a setting value with the encryption key for storage.
func sealSecret(key []byte, plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	ct, err := crypto.EncryptToken(key, plain)
	if err != nil {
		return "", err
	}
	return sealedSecretPrefix + base64.StdEncoding.EncodeToString(ct), nil
}

// openSecret reverses sealSecret. legacy is true for a value stored as plain
// text, which is returned unchanged.
func openSecret(key []byte, stored string) (plain string, legacy bool, err error) {
	if !strings.HasPrefix(stored, sealedSecretPrefix) {
		return stored, true, nil
	}
	ct, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, sealedSecretPrefix))
	if err != nil {
		return "", false, errors.New("the stored value is not valid")
	}
	plain, err = crypto.DecryptToken(key, ct)
	if err != nil {
		return "", false, err
	}
	return plain, false, nil
}

// openConsoleClientSecret turns the loaded console client secret into its
// plain text. A secret that the setup page saved is encrypted. One saved by an
// earlier version is plain text; it is used as it is and saved again
// encrypted. A value that did not come from the settings table (an
// environment variable) is left alone.
func (p *portalProxy) openConsoleClientSecret(secret string) string {
	key := p.Config.EncryptionKeyInBytes
	plain, legacy, err := openSecret(key, secret)
	if err != nil {
		slog.Error("unable to decrypt the stored console client secret: check ENCRYPTION_KEY", "error", err)
		return ""
	}
	if !legacy {
		return plain
	}
	stored, ok := console_config.ConfigLookup(consoleClientSecretName)
	if !ok || stored != secret || secret == "" || len(key) == 0 {
		return plain
	}
	if err := p.saveConsoleClientSecret(secret); err != nil {
		slog.Warn("unable to encrypt the stored console client secret", "error", err)
	}
	return plain
}

func (p *portalProxy) saveConsoleClientSecret(plain string) error {
	sealed, err := sealSecret(p.Config.EncryptionKeyInBytes, plain)
	if err != nil {
		return fmt.Errorf("encrypting the console client secret: %w", err)
	}
	repo, err := console_config.NewPostgresConsoleConfigRepository(p.DatabaseConnectionPool)
	if err != nil {
		return err
	}
	return repo.SetValue(systemGroupName, consoleClientSecretName, sealed)
}

// sealSetupSecrets replaces the console client secret of a setup request with
// its encrypted form, ready to be saved.
func (p *portalProxy) sealSetupSecrets(cfg *api.ConsoleConfig) error {
	sealed, err := sealSecret(p.Config.EncryptionKeyInBytes, cfg.ConsoleClientSecret)
	if err != nil {
		return err
	}
	cfg.ConsoleClientSecret = sealed
	return nil
}
