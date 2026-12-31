package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// runKubeScore starts the analysis and returns; the process runs in the
// background for at most timeout. When it ends, done is called once. If an
// error is returned nothing was started and done is not called.
func runKubeScore(job *AnalysisJob, timeout time.Duration, done func()) error {

	slog.Debug("a kube-score job was requested", "job", job.ID)

	job.update(func(j *AnalysisJob) {
		j.Busy = true
		j.Type = "kubescore"
		j.Format = "kubescore"
		setJobNameAndPath(j, "Kube-score")
	})

	// Namespace is validated at the HTTP boundary in run.go (FWT-923). The
	// guard here is defense-in-depth so a future caller that bypasses the
	// multipart handler still can't splice shell syntax into the script.
	if err := validateNamespace(job.Config.Namespace); err != nil {
		slog.Warn("kube-score rejected an invalid namespace", "job", job.ID, "error", err)
		job.update(func(j *AnalysisJob) { j.Busy, j.Status = false, "error" })
		return err
	}

	scriptPath := filepath.Join(getScriptFolder(), "kubescore-runner.sh")

	path := job.snapshot().Path
	slog.Info("running a kube-score job", "job", job.ID, "path", path)

	go func() {
		// Use our custom script which is a wrapper around kubescore
		defer done()

		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, "bash", scriptPath)
		// Give processes that outlive the kill a moment, then stop waiting
		cmd.WaitDelay = 5 * time.Second
		cmd.Dir = job.Folder
		// The script takes its input from the environment, so nothing from the
		// request is on the command line
		cmd.Env = []string{
			"KUBECONFIG=" + job.KubeConfigPath,
			"ANALYSIS_NAMESPACE=" + job.Config.Namespace,
		}

		start := time.Now()
		out, err := cmd.Output()
		end := time.Now()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = fmt.Errorf("the analysis was stopped after %s", timeout)
		}

		// Without this the job stays Busy forever, so the cleanup pass in
		// status.go never increments its counter and never evicts it from
		// the job map. runPopeye has always done this.
		duration := int(end.Sub(start).Seconds())
		job.update(func(j *AnalysisJob) {
			j.Busy = false
			j.Duration = duration
		})

		// Remove any config files when done
		job.RemoveTempFiles()

		// The completion line used to be logged before err was checked, so a
		// failed run still reported "Completed".
		if err != nil {
			// There was an error
			// Remove the folder
			// The job ends in error whatever happens to its folder
			job.update(func(j *AnalysisJob) { j.Status = "error" })
			folder, ok := job.confinedFolder()
			if !ok {
				slog.Error("refusing to touch a job folder outside the reports directory",
					"job", job.ID, "folder", job.Folder)
				return
			}
			if removeErr := os.Remove(folder); removeErr != nil {
				slog.Warn("could not remove the folder of a failed kube-score job",
					"job", job.ID, "folder", job.Folder, "error", removeErr)
			}
			slog.Error("kube-score job failed",
				"job", job.ID, "path", path, "duration", duration, "error", err)
		} else {
			folder, ok := job.confinedFolder()
			if !ok {
				slog.Error("refusing to write a report outside the reports directory",
					"job", job.ID, "folder", job.Folder)
				job.update(func(j *AnalysisJob) { j.Status = "error" })
				return
			}
			reportFile := filepath.Join(folder, "report.log")
			if writeErr := os.WriteFile(reportFile, out, reportFileMode); writeErr != nil {
				slog.Error("could not write the kube-score report",
					"job", job.ID, "file", reportFile, "error", writeErr)
			}
			job.update(func(j *AnalysisJob) { j.Status = "completed" })
			slog.Info("completed kube-score job",
				"job", job.ID, "path", path, "duration", duration)
		}
	}()

	return nil
}
