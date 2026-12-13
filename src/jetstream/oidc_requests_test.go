package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	sqlmock "gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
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
