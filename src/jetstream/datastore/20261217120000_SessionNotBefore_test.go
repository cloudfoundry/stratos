package datastore

import (
	"database/sql"
	"testing"

	"github.com/pressly/goose"
)

// The migration runs for real on SQLite, the provider the gate can run. Its
// statement uses only types and syntax that PostgreSQL and MySQL also accept.
func TestSessionNotBeforeMigrationOnSQLite(t *testing.T) {
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = goose.SetDialect("postgres") })

	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)

	for i := 0; i < 2; i++ { // twice: it must be safe to repeat
		txn, err := db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		if err := Up20261217120000(txn); err != nil {
			t.Fatalf("migration failed: %v", err)
		}
		if err := txn.Commit(); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := db.Exec(`INSERT INTO session_not_before (user_guid, not_before) VALUES ('u1', 5)`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO session_not_before (user_guid, not_before) VALUES ('u1', 6)`); err == nil {
		t.Error("a second row for the same user was accepted")
	}
}
