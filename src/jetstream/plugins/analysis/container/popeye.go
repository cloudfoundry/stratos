package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

type popEyeSummary struct {
	Score int    `json:"score"`
	Grade string `json:"grade"`
}

type popEyeResult struct {
	PopEye popEyeSummary `json:"popeye"`
}

// popeyeNamespaceSections are popeye's checks of resources that belong to a
// namespace. popeye ignores a name when the cluster has no such resource.
const popeyeNamespaceSections = "ciliumendpoints,ciliumnetworkpolicies,configmaps,cronjobs,daemonsets,deployments,gateways," +
	"horizontalpodautoscalers,httproutes,ingresses,jobs,networkpolicies,persistentvolumeclaims," +
	"poddisruptionbudgets,pods,replicasets,rolebindings,roles,secrets,serviceaccounts,services,statefulsets"

// popeyeArgs are the arguments for an analysis of one namespace, or of the
// whole cluster when namespace is empty.
func popeyeArgs(kubeConfigPath, namespace string) []string {
	// Without --force-exit-zero popeye exits with 1 when it finds an error in
	// the cluster. It still does when it cannot run.
	args := []string{"--kubeconfig", kubeConfigPath, "-o", "json", "--insecure-skip-tls-verify", "--force-exit-zero"}
	if namespace == "" {
		return append(args, "-A")
	}
	// popeye runs its checks at the same time on one shared store. The check
	// of the namespaces fills it with the pods of the whole cluster, which
	// then often end up in the report, so it is left out here.
	return append(args, "-n", namespace, "--sections", popeyeNamespaceSections)
}

// runPopeye starts the analysis and returns; the process runs in the
// background for at most timeout. When it ends, done is called once. If an
// error is returned nothing was started and done is not called.
func runPopeye(job *AnalysisJob, timeout time.Duration, done func()) error {

	slog.Debug("a popeye job was requested", "job", job.ID)

	job.update(func(j *AnalysisJob) {
		j.Busy = true
		j.Type = "popeye"
		j.Format = "popeye"
		setJobNameAndPath(j, "Popeye")
	})

	path := job.snapshot().Path
	slog.Info("running a popeye job", "job", job.ID, "path", path)

	// Namespace is validated at the HTTP boundary in run.go (FWT-923). The
	// guard here is defense-in-depth so a future caller that bypasses the
	// multipart handler still can't smuggle an argv option into popeye.
	if err := validateNamespace(job.Config.Namespace); err != nil {
		slog.Warn("popeye rejected an invalid namespace", "job", job.ID, "error", err)
		job.update(func(j *AnalysisJob) { j.Busy, j.Status = false, "error" })
		return err
	}

	args := popeyeArgs(job.KubeConfigPath, job.Config.Namespace)

	go func() {
		defer done()

		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		cmd := exec.CommandContext(ctx, "popeye", args...)
		// Give processes that outlive the kill a moment, then stop waiting
		cmd.WaitDelay = 5 * time.Second
		cmd.Dir = job.Folder

		start := time.Now()
		out, err := cmd.Output()
		end := time.Now()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = fmt.Errorf("the analysis was stopped after %s", timeout)
		}
		duration := int(end.Sub(start).Seconds())
		job.update(func(j *AnalysisJob) {
			j.EndTime = end
			j.Busy = false
			j.Duration = duration
		})

		// Remove any config files when done
		job.RemoveTempFiles()

		// This used to log "Completed kube score job" - the wrong analyzer -
		// and it did so before err was checked, so a failed run still
		// reported completion.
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
				slog.Warn("could not remove the folder of a failed popeye job",
					"job", job.ID, "folder", job.Folder, "error", removeErr)
			}
			slog.Error("popeye job failed",
				"job", job.ID, "path", path, "duration", duration, "error", err)
		} else {
			folder, ok := job.confinedFolder()
			if !ok {
				slog.Error("refusing to write a report outside the reports directory",
					"job", job.ID, "folder", job.Folder)
				job.update(func(j *AnalysisJob) { j.Status = "error" })
				return
			}
			reportFile := filepath.Join(folder, "report.json")
			if writeErr := os.WriteFile(reportFile, out, reportFileMode); writeErr != nil {
				slog.Error("could not write the popeye report",
					"job", job.ID, "file", reportFile, "error", writeErr)
			}
			job.update(func(j *AnalysisJob) { j.Status = "completed" })
			slog.Info("completed popeye job",
				"job", job.ID, "path", path, "duration", duration)

			// Parse the report
			if summary, parseErr := parsePopeyeReport(reportFile); parseErr == nil {
				result := serializePopeyeReport(summary)
				job.update(func(j *AnalysisJob) { j.Result = result })
			} else {
				// The parse failure used to be discarded, leaving job.Result
				// empty with no indication why.
				slog.Warn("could not parse the popeye report",
					"job", job.ID, "file", reportFile, "error", parseErr)
			}
		}
	}()

	return nil
}

func parsePopeyeReport(file string) (*popEyeSummary, error) {
	jsonFile, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer func() { _ = jsonFile.Close() }()

	data, err := io.ReadAll(jsonFile)
	if err != nil {
		return nil, err
	}

	result := popEyeResult{}
	if err = json.Unmarshal(data, &result); err != nil {
		return nil, errors.New("Failed to parse Popeye report")
	}

	return &result.PopEye, nil
}

func serializePopeyeReport(summary *popEyeSummary) string {
	jsonString, err := json.Marshal(summary)
	if err != nil {
		return ""
	}

	return string(jsonString)
}
