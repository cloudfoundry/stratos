package datastore

import (
	"database/sql"

	"github.com/pressly/goose"
)

func init() {
	goose.AddMigration(Up20261213120000, nil)
}

// Up20261213120000 replaces the integer session id with a random string id
// written by the session store (GH #5790). Sequential ids are predictable,
// and the raw id travels beyond the signed cookie: into Kubernetes terminal
// pod and secret annotations, and into session_data rows.
//
// Drop-and-recreate, as in 20260808120000: sessions are ephemeral, so the
// cost is a one-time sign-out on upgrade (release-noted). session_data rows
// and kube-terminal pods tagged with old integer ids no longer match any
// session, and the existing cleanup passes remove them.
func Up20261213120000(txn *sql.Tx) error {
	dialect := goose.GetDialect()

	if _, err := txn.Exec("DROP TABLE IF EXISTS sessions;"); err != nil {
		return err
	}

	var createSessions string
	if _, ok := dialect.(*goose.PostgresDialect); ok {
		createSessions = `CREATE TABLE sessions (
			id            VARCHAR(64) PRIMARY KEY,
			session_data  TEXT NOT NULL,
			created_on    TIMESTAMP WITH TIME ZONE NOT NULL,
			modified_on   TIMESTAMP WITH TIME ZONE NOT NULL,
			expires_on    TIMESTAMP WITH TIME ZONE NOT NULL);`
	} else if _, ok := dialect.(*goose.MySQLDialect); ok {
		createSessions = `CREATE TABLE sessions (
			id            VARCHAR(64) NOT NULL,
			session_data  LONGTEXT NOT NULL,
			created_on    DATETIME NOT NULL,
			modified_on   DATETIME NOT NULL,
			expires_on    DATETIME NOT NULL,
			PRIMARY KEY (id));`
	} else {
		// SQLite allows NULL in a non-integer primary key unless told not to.
		createSessions = `CREATE TABLE sessions (
			id            VARCHAR(64) NOT NULL PRIMARY KEY,
			session_data  TEXT NOT NULL,
			created_on    TIMESTAMP NOT NULL,
			modified_on   TIMESTAMP NOT NULL,
			expires_on    TIMESTAMP NOT NULL);`
	}

	_, err := txn.Exec(createSessions)
	return err
}
