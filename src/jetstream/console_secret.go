package main

import (
	"fmt"
	"log/slog"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/console_config"
)

// consoleClientSecretName is the setting that holds the console's UAA client
// secret.
const consoleClientSecretName = "CONSOLE_CLIENT_SECRET"

// openConsoleClientSecret turns the loaded console client secret into its
// plain text. A secret that the setup page saved is encrypted. One saved by an
// earlier version is plain text; it is used as it is and saved again
// encrypted. A value that did not come from the settings table (an
// environment variable) is left alone.
func (p *portalProxy) openConsoleClientSecret(secret string) string {
	key := p.Config.EncryptionKeyInBytes
	plain, legacy, err := crypto.OpenSecret(key, secret)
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
	sealed, err := crypto.SealSecret(p.Config.EncryptionKeyInBytes, plain)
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
	sealed, err := crypto.SealSecret(p.Config.EncryptionKeyInBytes, cfg.ConsoleClientSecret)
	if err != nil {
		return err
	}
	cfg.ConsoleClientSecret = sealed
	return nil
}
