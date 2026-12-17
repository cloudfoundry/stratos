package main

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"

	"github.com/labstack/echo/v5"
)

func (a *Analyzer) status(ec *echo.Context) error {
	err := a.doStatus(ec)
	if err != nil {
		slog.Error("the analysis status request failed", "error", err)
	}
	return err
}

func (a *Analyzer) doStatus(ec *echo.Context) error {
	slog.Debug("analysis status request")
	req := ec.Request()

	// Body contains an array of IDs that the client thinks are running
	// We send back updated status for each

	// Get the list of IDs
	defer func() { _ = req.Body.Close() }()
	body, err := io.ReadAll(req.Body)
	if err != nil {
		return errors.New("Could not read body")
	}

	ids := make([]string, 0)
	if err := json.Unmarshal(body, &ids); err != nil {
		return errors.New("Failed to parse body")
	}

	a.jobsLock.Lock()
	defer a.jobsLock.Unlock()

	response := make(map[string]*AnalysisJob)
	for _, id := range ids {
		if a.jobs[id] == nil {
			// Client has a running job that we know nothing about - so must be an error
			job := &AnalysisJob{
				ID:     id,
				Status: "error",
			}
			response[id] = job
		} else {
			response[id] = a.jobs[id].snapshot()
		}
	}

	// Go through all of the jobs we have and increment the cleanup counter of those that are finished
	// Assume after 5 requests to the status API that the caller has the info they need for the completed job
	// and remove it
	cleanup := make([]string, 0)
	for id, job := range a.jobs {
		// If the job has finished, increment the cleanup counter
		// We will remove it from our cache once we are pretty sure Jetstream has the status
		finished := false
		job.update(func(j *AnalysisJob) {
			if !j.Busy {
				j.CleanupCounter++
				finished = j.CleanupCounter > 5
			}
		})
		if finished {
			cleanup = append(cleanup, id)
		}
	}

	for _, id := range cleanup {
		delete(a.jobs, id)
	}

	// The encode error used to be discarded, so a failure to serialise the
	// response was reported to the caller as a success.
	return ec.JSON(200, response)
}
