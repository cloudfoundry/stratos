package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v5"
)

// installFakeAnalyzer puts an executable called name first on PATH. It
// prints output and exits with code.
func installFakeAnalyzer(t *testing.T, name, output string, code int) {
	t.Helper()
	dir := t.TempDir()
	script := "#!/bin/sh\ncat <<'EOF'\n" + output + "\nEOF\nexit " + string(rune('0'+code)) + "\n"
	if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// newTestJob returns a job whose folder is inside a reports directory.
func newTestJob(t *testing.T, id string) *AnalysisJob {
	t.Helper()
	base := t.TempDir()
	folder := filepath.Join(base, "user", "endpoint", id)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	return &AnalysisJob{ID: id, Base: base, Folder: folder, Config: &kubeAnalyzerConfig{}}
}

// pollStatus asks for the job's status the way the console does, until it has
// left "running", and returns it.
// statusView is the part of a status response the tests look at.
type statusView struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

func pollStatus(t *testing.T, a *Analyzer, id string) statusView {
	t.Helper()
	e := echo.New()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		req := httptest.NewRequest(http.MethodPost, "/status", strings.NewReader(`["`+id+`"]`))
		rec := httptest.NewRecorder()
		if err := a.doStatus(e.NewContext(req, rec)); err != nil {
			t.Fatal(err)
		}
		var got map[string]statusView
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if st := got[id].Status; st != "running" && st != "" {
			return got[id]
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("the job never finished")
	return statusView{}
}

// A run changes the job's fields from its own goroutine while status
// requests read them; under the race detector this fails without a lock.
func TestRunningJobFieldsSafeAgainstStatusRequests(t *testing.T) {
	installFakeAnalyzer(t, "popeye", `{"popeye":{"score":90,"grade":"A"}}`, 0)
	a := &Analyzer{jobs: map[string]*AnalysisJob{}}
	job := newTestJob(t, "j1")
	job.Status = "running"
	a.jobs[job.ID] = job

	if err := runPopeye(job, time.Minute, func() {}); err != nil {
		t.Fatal(err)
	}
	got := pollStatus(t, a, job.ID)
	if got.Status != "completed" {
		t.Fatalf("status = %q, want completed", got.Status)
	}
}

// The same for a run that fails.
func TestFailedJobFieldsSafeAgainstStatusRequests(t *testing.T) {
	installFakeAnalyzer(t, "popeye", `boom`, 1)
	a := &Analyzer{jobs: map[string]*AnalysisJob{}}
	job := newTestJob(t, "j2")
	job.Status = "running"
	a.jobs[job.ID] = job

	if err := runPopeye(job, time.Minute, func() {}); err != nil {
		t.Fatal(err)
	}
	if got := pollStatus(t, a, job.ID); got.Status != "error" {
		t.Fatalf("status = %q, want error", got.Status)
	}
}

// snapshot copies the job field by field; a field added to the struct and
// left out of it would silently come back empty.
func TestSnapshotCopiesEveryField(t *testing.T) {
	job := &AnalysisJob{}
	v := reflect.ValueOf(job).Elem()
	for i := 0; i < v.NumField(); i++ {
		f := v.Field(i)
		if v.Type().Field(i).Name == "mu" {
			continue
		}
		switch f.Kind() {
		case reflect.String:
			f.SetString("x")
		case reflect.Int:
			f.SetInt(7)
		case reflect.Bool:
			f.SetBool(true)
		case reflect.Pointer:
			f.Set(reflect.New(f.Type().Elem()))
		case reflect.Slice:
			f.Set(reflect.MakeSlice(f.Type(), 1, 1))
		case reflect.Struct:
			f.Set(reflect.ValueOf(time.Unix(1, 0)))
		}
	}
	snap := reflect.ValueOf(job.snapshot()).Elem()
	for i := 0; i < v.NumField(); i++ {
		if v.Type().Field(i).Name == "mu" {
			continue
		}
		if snap.Field(i).IsZero() {
			t.Errorf("snapshot did not copy %s", v.Type().Field(i).Name)
		}
	}
}
