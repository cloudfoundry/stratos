package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/labstack/echo/v5"
)

// Status requests prune the job map while runs add to it; without a lock
// this fails under the race detector (and can kill the process).
func TestJobsMapSafeForConcurrentUse(t *testing.T) {
	a := &Analyzer{jobs: map[string]*AnalysisJob{}}
	e := echo.New()
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 200; j++ {
				a.jobsLock.Lock()
				a.jobs[fmt.Sprintf("%d-%d", i, j)] = &AnalysisJob{}
				a.jobsLock.Unlock()
			}
		}(i)
		go func() {
			defer wg.Done()
			for j := 0; j < 50; j++ {
				req := httptest.NewRequest(http.MethodPost, "/status", strings.NewReader(`["x"]`))
				c := e.NewContext(req, httptest.NewRecorder())
				_ = a.doStatus(c)
			}
		}()
	}
	wg.Wait()
}
