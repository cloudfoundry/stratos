package datastore

import (
	"database/sql"
	"testing"

	_ "github.com/ncruces/go-sqlite3/driver"
	"github.com/pressly/goose"
)

// The migration runs for real on SQLite, the provider the gate can run:
// integer sessions from 20260808120000 go, and the new table takes the
// random string ids the session store now writes.
func TestRandomSessionIdsMigrationOnSQLite(t *testing.T) {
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

	if _, err := db.Exec(`CREATE TABLE sessions (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		session_data TEXT NOT NULL, created_on TIMESTAMP NOT NULL,
		modified_on TIMESTAMP NOT NULL, expires_on TIMESTAMP NOT NULL);
		INSERT INTO sessions (session_data, created_on, modified_on, expires_on)
		VALUES ('old', 0, 0, 0);`); err != nil {
		t.Fatal(err)
	}

	txn, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := Up20261213120000(txn); err != nil {
		t.Fatalf("migration failed: %v", err)
	}
	if err := txn.Commit(); err != nil {
		t.Fatal(err)
	}

	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM sessions`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("%d integer-id sessions survived the migration, want 0", n)
	}

	id := "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	if _, err := db.Exec(`INSERT INTO sessions (id, session_data, created_on, modified_on, expires_on)
		VALUES (?, 'new', 0, 0, 0)`, id); err != nil {
		t.Fatalf("insert with a string id: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO sessions (id, session_data, created_on, modified_on, expires_on)
		VALUES (?, 'dup', 0, 0, 0)`, id); err == nil {
		t.Error("a duplicate session id was accepted")
	}
	var got string
	if err := db.QueryRow(`SELECT id FROM sessions`).Scan(&got); err != nil || got != id {
		t.Errorf("read back id %q (err %v), want %q", got, err, id)
	}
}
