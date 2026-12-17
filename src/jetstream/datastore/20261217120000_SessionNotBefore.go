package datastore

import (
	"database/sql"

	"github.com/pressly/goose"
)

func init() {
	goose.AddMigration(Up20261217120000, nil)
}

// Up20261217120000 adds the per-user time before which a session no longer
// counts as signed in. A user with no row has no such time, so every session
// stays valid until the user changes their password in Stratos.
// The statement is plain SQL that PostgreSQL, MySQL and SQLite all accept.
func Up20261217120000(txn *sql.Tx) error {
	_, err := txn.Exec(`CREATE TABLE IF NOT EXISTS session_not_before (
		user_guid   VARCHAR(64) NOT NULL,
		not_before  BIGINT      NOT NULL,
		PRIMARY KEY (user_guid));`)
	return err
}
