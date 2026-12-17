package main

import (
	"errors"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
	sqlmock "gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/localusers"
)

// When the local admin account cannot be made, nothing is saved that would
// record setup as done, so setup can be tried again.
func TestLocalSetupSavesNothingWhenTheAccountFails(t *testing.T) {
	req := setupMockReq("POST", "", map[string]string{"local_admin_password": "a-good-password"})
	_, _, ctx, pp, db, mock := setupHTTPTest(req)
	defer db.Close()
	pp.env = env.NewVarSet(env.WithMapLookup(map[string]string{"SETUP_TOKEN_REQUIRED": "false"}))
	pp.Config.ConsoleConfig = &api.ConsoleConfig{}

	mock.ExpectQuery(findUserGUID).WillReturnRows(sqlmock.NewRows([]string{"user_guid"}))
	mock.ExpectExec(addLocalUser).WillReturnError(errors.New("disk full"))

	err := pp.setupSaveConfig(ctx)
	code, _ := shadowCode(t, err)
	require.Equal(t, http.StatusInternalServerError, code)
	// Any query to the config table would have been an unexpected call.
	require.NoError(t, mock.ExpectationsWereMet())
}

// An account left by a failed attempt gets the password of the retry.
func TestLocalSetupRetryReplacesThePassword(t *testing.T) {
	db, err := datastore.GetInMemorySQLLiteConnection()
	require.NoError(t, err)
	defer db.Close()
	pp := &portalProxy{DatabaseConnectionPool: db}

	first := &api.ConsoleConfig{LocalUserPassword: "first-password"}
	require.NoError(t, pp.createSetupLocalUser(first))
	second := &api.ConsoleConfig{LocalUserPassword: "second-password"}
	require.NoError(t, pp.createSetupLocalUser(second))

	repo, _ := localusers.NewPgsqlLocalUsersRepository(db)
	guid, err := repo.FindUserGUID("admin")
	require.NoError(t, err)
	hash, err := repo.FindPasswordHash(guid)
	require.NoError(t, err)
	require.NoError(t, crypto.CheckPasswordHash("second-password", hash))
	require.Error(t, crypto.CheckPasswordHash("first-password", hash))
	user, err := repo.FindUser(guid)
	require.NoError(t, err)
	require.Equal(t, "stratos.admin", user.Scope)
}
