package main

import (
	"fmt"
	"log/slog"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/localusers"
)

// setupLocalAdminName and setupLocalAdminScope are the account and scope the
// local-user setup saves.
const (
	setupLocalAdminName  = "admin"
	setupLocalAdminScope = "stratos.admin"
)

// createSetupLocalUser makes the local admin account for a setup request. It
// runs before the setup is recorded as done, so a failure leaves setup open to
// be tried again. An account left by an earlier failed attempt gets the new
// password.
func (p *portalProxy) createSetupLocalUser(consoleConfig *api.ConsoleConfig) error {
	consoleConfig.LocalUser = setupLocalAdminName
	consoleConfig.LocalUserScope = setupLocalAdminScope

	repo, err := localusers.NewPgsqlLocalUsersRepository(p.DatabaseConnectionPool)
	if err != nil {
		return err
	}

	guid, err := repo.FindUserGUID(consoleConfig.LocalUser)
	if err != nil {
		return setupInitialiseLocalUsersConfiguration(consoleConfig, p)
	}

	user, err := repo.FindUser(guid)
	if err != nil {
		return err
	}
	hash, err := crypto.HashPassword(consoleConfig.LocalUserPassword)
	if err != nil {
		return fmt.Errorf("unable to hash the local admin password: %w", err)
	}
	user.PasswordHash = hash
	user.Scope = consoleConfig.LocalUserScope
	if err := repo.UpdateLocalUser(user); err != nil {
		slog.Error("unable to update the Stratos local user", "user", guid, "error", err)
		return err
	}
	return nil
}
