package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/labstack/echo/v5"
)

func lookupFrom(m map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
}

func TestLimitsDefaultWhenUnset(t *testing.T) {
	l := loadJobLimits(lookupFrom(nil))
	if l.maxJobs != 8 || l.timeout != 30*time.Minute {
		t.Fatalf("got %+v, want 8 jobs and 30 minutes", l)
	}
}

func TestLimitsReadFromSettings(t *testing.T) {
	l := loadJobLimits(lookupFrom(map[string]string{maxJobsEnvVar: "3", jobTimeoutEnvVar: " 5 "}))
	if l.maxJobs != 3 || l.timeout != 5*time.Minute {
		t.Fatalf("got %+v, want 3 jobs and 5 minutes", l)
	}
}

func TestLimitsIgnoreBadValues(t *testing.T) {
	for _, v := range []string{"", "abc", "0", "-4", "1.5"} {
		l := loadJobLimits(lookupFrom(map[string]string{maxJobsEnvVar: v, jobTimeoutEnvVar: v}))
		if l.maxJobs != 8 || l.timeout != 30*time.Minute {
			t.Errorf("value %q: got %+v, want the defaults", v, l)
		}
	}
}

func TestReserveSlotStopsAtTheLimit(t *testing.T) {
	a := &Analyzer{limits: jobLimits{maxJobs: 2, timeout: time.Minute}}
	for i := 1; i <= 2; i++ {
		if !a.reserveSlot() {
			t.Fatalf("slot %d should be free", i)
		}
	}
	if a.reserveSlot() {
		t.Fatal("a third slot was given out")
	}
	a.releaseSlot()
	if !a.reserveSlot() {
		t.Fatal("a released slot should be free again")
	}
}

// Over the limit the request is refused with 429 and nothing is stored.
func TestRunRefusedWhenTooManyAreRunning(t *testing.T) {
	a := &Analyzer{jobs: map[string]*AnalysisJob{}, limits: jobLimits{maxJobs: 1, timeout: time.Minute}}
	a.running = 1
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/run/popeye", nil)
	c := e.NewContext(req, httptest.NewRecorder())
	c.SetPathValues(echo.PathValues{{Name: "analyzer", Value: "popeye"}})

	err := a.doRun(c)
	var he *echo.HTTPError
	if !errors.As(err, &he) || he.Code != http.StatusTooManyRequests {
		t.Fatalf("got %v, want a 429", err)
	}
	if a.running != 1 {
		t.Fatalf("running = %d, a refused request must not change it", a.running)
	}
}

// A request that fails before anything starts gives its slot back.
func TestRunReleasesItsSlotOnEarlyFailure(t *testing.T) {
	a := &Analyzer{jobs: map[string]*AnalysisJob{}, limits: jobLimits{maxJobs: 1, timeout: time.Minute}}
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/run/popeye", nil)
	c := e.NewContext(req, httptest.NewRecorder())
	c.SetPathValues(echo.PathValues{{Name: "analyzer", Value: "popeye"}})
	if err := a.doRun(c); err == nil {
		t.Fatal("expected an error for the missing ID header")
	}
	if a.running != 0 {
		t.Fatalf("running = %d, want 0", a.running)
	}
}

// An analysis that outlives the timeout is stopped, reported as an error and
// gives its slot back.
func TestAnalysisStoppedAfterTimeout(t *testing.T) {
	installFakeAnalyzer(t, "popeye", "", 0)
	// Replace the stand-in with one that never finishes
	dir := filepath.SplitList(os.Getenv("PATH"))[0]
	if err := os.WriteFile(filepath.Join(dir, "popeye"), []byte("#!/bin/sh\nexec sleep 60\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	a := &Analyzer{jobs: map[string]*AnalysisJob{}}
	job := newTestJob(t, "slow")
	job.Status = "running"
	a.jobs[job.ID] = job
	if !a.reserveSlot() {
		t.Fatal("no slot")
	}

	start := time.Now()
	if err := runPopeye(job, 200*time.Millisecond, a.releaseSlot); err != nil {
		t.Fatal(err)
	}
	if got := pollStatus(t, a, job.ID); got.Status != "error" {
		t.Fatalf("status = %q, want error", got.Status)
	}
	if time.Since(start) > 20*time.Second {
		t.Fatal("the analysis was not stopped")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		a.jobsLock.Lock()
		n := a.running
		a.jobsLock.Unlock()
		if n == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("running = %d, the slot was not released", n)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
