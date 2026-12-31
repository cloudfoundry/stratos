package main

import (
	"bytes"
	"io/fs"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v5"
)

type runPart struct{ id, body string }

// postRun sends a run request with the given parts to an analyzer whose
// reports are kept in dir.
func postRun(t *testing.T, dir, engine string, parts ...runPart) (*Analyzer, error) {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for _, p := range parts {
		h := textproto.MIMEHeader{}
		h.Set("Content-ID", p.id)
		part, err := w.CreatePart(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte(p.body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	a := &Analyzer{jobs: map[string]*AnalysisJob{}, reportsDir: dir, limits: jobLimits{maxJobs: 1, timeout: time.Minute}}
	req := httptest.NewRequest(http.MethodPost, "/run/"+engine, &buf)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set(idHeaderName, "user/endpoint/job")
	c := echo.New().NewContext(req, httptest.NewRecorder())
	c.SetPathValues(echo.PathValues{{Name: "analyzer", Value: engine}})
	return a, a.doRun(c)
}

var (
	kubeconfigPart = runPart{"kubeconfig", "users: []"}
	jobPart        = runPart{"job", `{"id":"job"}`}
	bodyPart       = runPart{"body", `{}`}
)

// The kubeconfig holds the user's credentials. A request that starts nothing
// must not leave it on the reports volume.
func TestRefusedRunLeavesNoKubeconfig(t *testing.T) {
	cases := []struct {
		name, engine string
		parts        []runPart
	}{
		{"no job", "popeye", []runPart{kubeconfigPart, bodyPart}},
		{"unknown analyzer", "other", []runPart{kubeconfigPart, jobPart, bodyPart}},
		{"refused namespace", "popeye", []runPart{kubeconfigPart, jobPart, {"body", `{"namespace":"a;b"}`}}},
		{"refused file name", "popeye", []runPart{kubeconfigPart, jobPart, {"../x", ""}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if _, err := postRun(t, dir, tc.engine, tc.parts...); err == nil {
				t.Fatal("the request should be refused")
			}
			_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
				if err == nil && !d.IsDir() {
					t.Errorf("left behind: %s", strings.TrimPrefix(path, dir))
				}
				return nil
			})
		})
	}
}

// Only the user that runs the service can read the kubeconfig and the reports.
func TestAnalysisFilesArePrivate(t *testing.T) {
	installFakeAnalyzer(t, "popeye", "", 0)
	bin := filepath.SplitList(os.Getenv("PATH"))[0]
	seen := filepath.Join(t.TempDir(), "seen")
	script := "#!/bin/sh\nls -l kubeconfig > '" + seen + "'\necho '{\"popeye\":{}}'\n"
	if err := os.WriteFile(filepath.Join(bin, "popeye"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	a, err := postRun(t, dir, "popeye", kubeconfigPart, jobPart, bodyPart)
	if err != nil {
		t.Fatal(err)
	}
	if got := pollStatus(t, a, "job"); got.Status != "completed" {
		t.Fatalf("status = %q, want completed", got.Status)
	}

	mode, err := os.ReadFile(seen)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(mode), "-rw-------") {
		t.Errorf("kubeconfig while the analysis runs: %.10s, want -rw-------", mode)
	}
	job := filepath.Join(dir, "user", "endpoint", "job")
	for path, want := range map[string]fs.FileMode{
		filepath.Join(dir, "user"):        0o700,
		job:                               0o700,
		filepath.Join(job, "report.json"): 0o600,
	} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if got := info.Mode().Perm(); got != want {
			t.Errorf("%s: mode %o, want %o", strings.TrimPrefix(path, dir), got, want)
		}
	}
}
