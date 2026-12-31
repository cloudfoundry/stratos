package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"

	"github.com/labstack/echo/v5"
)

const idHeaderName = "X-Stratos-Analaysis-ID"

// The kubeconfig holds the user's credentials and the reports describe the
// cluster, so only the user that runs this service can read them.
const (
	reportFolderMode = 0o700
	reportFileMode   = 0o600
)

func (a *Analyzer) run(ec *echo.Context) error {
	err := a.doRun(ec)
	if err != nil {
		slog.Error("the analysis run request failed", "analyzer", ec.Param("analyzer"), "error", err)
	}
	return err
}

func (a *Analyzer) doRun(ec *echo.Context) error {

	engine := ec.Param("analyzer")
	slog.Debug("running an analyzer", "analyzer", engine)

	// Each analysis is a child process, so only a set number run at once. The
	// slot is handed to the run, which gives it back when the process ends.
	if !a.reserveSlot() {
		slog.Warn("refusing an analysis, too many are running", "analyzer", engine)
		return echo.NewHTTPError(http.StatusTooManyRequests, "too many analyses are running, try again later")
	}
	started := false
	defer func() {
		if !started {
			a.releaseSlot()
		}
	}()

	if len(engine) == 0 {
		const msg = "no analyzer specified"
		slog.Warn(msg)
		return errors.New(msg)
	}

	// ID is username/endpoint/id
	id := ec.Request().Header.Get(idHeaderName)
	if len(id) == 0 {
		return errors.New("Mising ID header")
	}

	// The ID header is "user/endpoint/id" — a nested but local path. Reject
	// any value that would escape reportsDir (e.g. "../../etc"). This also
	// confines job.Folder, which the analyzers write reports into.
	folder, err := jobFolder(a.reportsDir, id)
	if err != nil {
		return errors.New("Invalid ID header")
	}
	if err := os.MkdirAll(folder, reportFolderMode); err != nil {
		const msg = "could not create the folder for the analysis report"
		slog.Error(msg, "folder", folder, "error", err)
		return errors.New(msg)
	}

	// A started run removes its files when it ends. When nothing starts they
	// are removed here, and so is the folder unless it holds something else.
	tempFiles := make([]string, 0)
	defer func() {
		if !started {
			(&AnalysisJob{ID: id, Base: a.reportsDir, TempFiles: tempFiles}).RemoveTempFiles()
			_ = os.Remove(folder)
		}
	}()
	reader, err := ec.Request().MultipartReader()
	if err != nil {
		const msg = "could not parse the request payload"
		slog.Error(msg, "analyzer", engine, "error", err)
		return errors.New(msg)
	}

	job := AnalysisJob{}
	params := kubeAnalyzerConfig{}

	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			const msg = "unexpected error when retrieving a part of the message"
			slog.Error(msg, "analyzer", engine, "error", err)
			return fmt.Errorf("%s: %w", msg, err)
		}
		defer func() { _ = part.Close() }()
		fileBytes, err := io.ReadAll(part)
		if err != nil {
			const msg = "failed to read the content of a part of the message"
			slog.Error(msg, "analyzer", engine, "error", err)
			return fmt.Errorf("%s: %w", msg, err)
		}
		filename := part.Header.Get("Content-ID")

		// Decide what to do with the part
		switch filename {
		case "job":
			if err = json.Unmarshal(fileBytes, &job); err != nil {
				return fmt.Errorf("Can not parse Job: %v", err)
			}
		case "body":
			if err = json.Unmarshal(fileBytes, &params); err != nil {
				return fmt.Errorf("Can not parse parameters: %v", err)
			}
			// Validate attacker-controlled fields at the HTTP boundary before
			// any value flows into shell scripts or exec.Command (FWT-923).
			if err = validateNamespace(params.Namespace); err != nil {
				return fmt.Errorf("invalid job parameter: %v", err)
			}
			job.Config = &params
		default:
			// Reject multipart parts whose Content-ID header attempts path
			// traversal (e.g. "../../etc/cron.d/evil"). Default Go
			// filepath.Join does not reject `..` in the second argument —
			// validateContentID does, and returns a path confined to folder.
			fullpath, err := validateContentID(filename, folder)
			if err != nil {
				return fmt.Errorf("invalid multipart filename: %v", err)
			}
			if err = os.WriteFile(fullpath, fileBytes, reportFileMode); err != nil {
				const msg = "could not write the file data"
				slog.Error(msg, "file", filename, "path", fullpath, "error", err)
				return fmt.Errorf("%s: %s", msg, filename)
			}
			if filename == "kubeconfig" {
				job.KubeConfigPath = fullpath
			}
			tempFiles = append(tempFiles, fullpath)
		}
	}

	if len(job.ID) == 0 {
		return errors.New("Invalid Job metadata supplied")
	}

	job.Folder = folder
	job.Base = a.reportsDir
	job.TempFiles = tempFiles

	// Store the job so we track which jobs are running. It is marked busy
	// before it is published so a status request cannot count it as finished.
	job.Status = "running"
	job.Busy = true
	a.jobsLock.Lock()
	a.jobs[job.ID] = &job
	a.jobsLock.Unlock()

	timeout := a.limitsOrDefault().timeout
	switch engine {
	case "popeye":
		err = runPopeye(&job, timeout, a.releaseSlot)
		started = err == nil
	case "kube-score":
		err = runKubeScore(&job, timeout, a.releaseSlot)
		started = err == nil
	// case "sonobuoy":
	// 	runSonobuoy(dbStore, file, folder, report, requestBody)
	default:
		job.update(func(j *AnalysisJob) { j.Busy, j.Status = false, "error" })
		return fmt.Errorf("Unkown analyzer: %s", engine)
	}

	if err != nil {
		job.update(func(j *AnalysisJob) { j.Busy, j.Status = false, "error" })
		slog.Error("error running the analyzer", "analyzer", engine, "job", job.ID, "error", err)
	}

	// The run goroutine keeps changing the job, so reply with a copy
	return ec.JSON(http.StatusOK, job.snapshot())
}
