package store

import (
	"database/sql"
	"regexp"
	"testing"

	_ "github.com/ncruces/go-sqlite3/driver"
)

// PostgreSQL refuses an update that sets a column twice; SQLite and MySQL
// take the last value.
func TestUpdateReportSetsEachColumnOnce(t *testing.T) {
	seen := map[string]bool{}
	for _, m := range regexp.MustCompile(`(\w+) = \$\d+`).FindAllStringSubmatch(updateReport, -1) {
		if seen[m[1]] {
			t.Errorf("%s is in the update twice: %s", m[1], updateReport)
		}
		seen[m[1]] = true
	}
}

func TestUpdateReportSavesTheRun(t *testing.T) {
	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`CREATE TABLE analysis (id, endpoint, endpoint_type, name, user_guid, path, type, format,
		created TIMESTAMP, acknowledged BOOLEAN, status, duration INT, result)`); err != nil {
		t.Fatal(err)
	}
	reports, err := NewAnalysisDBStore(db)
	if err != nil {
		t.Fatal(err)
	}
	report := AnalysisRecord{ID: "r1", UserID: "u1", EndpointID: "e1", EndpointType: "k8s", Name: "new", Status: "pending"}
	if _, err := reports.Save(report); err != nil {
		t.Fatal(err)
	}

	report.Type, report.Format, report.Read, report.Status = "popeye", "popeye-json", true, "completed"
	report.Duration, report.Result, report.Name, report.Path = 7, `{"score":80}`, "Popeye: demo", "demo"
	if err := reports.UpdateReport("u1", &report); err != nil {
		t.Fatal(err)
	}
	got, err := reports.Get("u1", "r1")
	if err != nil {
		t.Fatal(err)
	}
	if *got != report {
		t.Errorf("saved %+v, want %+v", *got, report)
	}
}
