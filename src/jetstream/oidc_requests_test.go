package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	sqlmock "gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/tokens"
	"github.com/cloudfoundry/stratos/src/jetstream/testutils"
)

func oidcTokenRows(t *testing.T, owner string, metadata api.OAuth2Metadata) *sqlmock.Rows {
	t.Helper()
	meta, err := json.Marshal(metadata)
	if err != nil {
		t.Fatal(err)
	}
	enc, _ := crypto.EncryptToken(mockEncryptionKey, testutils.MockUAAToken)
	rows := testutils.GetEmptyTokenRows()
	rows.AddRow(testutils.MockTokenGUID, enc, enc, time.Now().AddDate(0, 0, -1).Unix(), false, "OIDC", string(meta), owner, nil, true)
	return rows
}

// An issuer taken from a user's kubeconfig is refused when it is not a
// public-style https address, before any request is made.
func TestRefreshOidcTokenRefusesAnUnsafeIssuer(t *testing.T) {
	t.Parallel()

	db, mock, _ := sqlmock.New()
	defer db.Close()
	pp := setupPortalProxy(db)
	pp.DatabaseConnectionPool = db

	mock.ExpectQuery(selectAnyFromTokens).
		WillReturnRows(oidcTokenRows(t, testutils.MockAccount, api.OAuth2Metadata{IssuerURL: "https://169.254.169.254/latest"}))

	_, err := pp.RefreshOidcToken(true, testutils.MockCFGUID, testutils.MockAccount, "console-client", "console-secret", "https://uaa.example.com")
	if err == nil || !strings.Contains(err.Error(), "refused") {
		t.Fatalf("expected the issuer to be refused, got %v", err)
	}
}

// Refreshing a system-shared token updates the shared row; it does not copy
// the token to the user who happened to trigger the refresh.
func TestRefreshOidcTokenSavesUnderTheRowOwner(t *testing.T) {
	t.Parallel()

	mockIdP := setupMockServer(t,
		msRoute("/oauth/token"),
		msMethod("POST"),
		msStatus(http.StatusOK),
		msBody(jsonMust(api.UAAResponse{AccessToken: mockUAAToken, RefreshToken: mockUAAToken, IDToken: mockUAAToken})))
	defer mockIdP.Close()

	db, mock, _ := sqlmock.New()
	defer db.Close()
	pp := setupPortalProxy(db)
	pp.DatabaseConnectionPool = db

	mock.ExpectQuery(selectAnyFromTokens).
		WillReturnRows(oidcTokenRows(t, tokens.SystemSharedUserGuid, api.OAuth2Metadata{}))
	mock.ExpectQuery(`SELECT (.+) FROM cnsis`).WillReturnRows(testutils.ExpectNoRows())
	mock.ExpectQuery(`SELECT COUNT`).
		WithArgs(testutils.MockCFGUID, tokens.SystemSharedUserGuid).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))
	mock.ExpectExec(updateTokens).WillReturnResult(sqlmock.NewResult(1, 1))

	if _, err := pp.RefreshOidcToken(true, testutils.MockCFGUID, testutils.MockAccount, "c", "s", mockIdP.URL); err != nil {
		t.Fatalf("RefreshOidcToken: %v", err)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("the token was not saved under the shared owner: %v", err)
	}
}
