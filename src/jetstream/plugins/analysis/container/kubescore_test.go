package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The script gets the namespace and the kubeconfig path from its environment
// and has no arguments.
func TestKubeScoreInputIsNotOnTheCommandLine(t *testing.T) {
	scripts := t.TempDir()
	script := "echo \"args=$# ns=$ANALYSIS_NAMESPACE config=$KUBECONFIG\"\n"
	if err := os.WriteFile(filepath.Join(scripts, "kubescore-runner.sh"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv(scriptsDirEnvVar, scripts)

	a := &Analyzer{jobs: map[string]*AnalysisJob{}}
	job := newTestJob(t, "kubescore-input")
	job.Status = "running"
	job.Config = &kubeAnalyzerConfig{Namespace: "demo"}
	job.KubeConfigPath = filepath.Join(job.Folder, "kubeconfig")
	a.jobs[job.ID] = job
	if err := runKubeScore(job, time.Minute, func() {}); err != nil {
		t.Fatal(err)
	}
	if got := pollStatus(t, a, job.ID); got.Status != "completed" {
		t.Fatalf("status = %q, want completed", got.Status)
	}
	out, err := os.ReadFile(filepath.Join(job.Folder, "report.log"))
	if err != nil {
		t.Fatal(err)
	}
	if want := "args=0 ns=demo config=" + job.KubeConfigPath + "\n"; string(out) != want {
		t.Fatalf("script input = %q, want %q", out, want)
	}
}

// The real script limits kubectl to the namespace, reads every namespace when
// none is given, and refuses a name that is not valid.
func TestKubeScoreScriptNamespace(t *testing.T) {
	bin := t.TempDir()
	stub := "#!/bin/sh\nif [ \"$1\" = api-resources ]; then echo pods; else echo \"$@\"; fi\n"
	if err := os.WriteFile(filepath.Join(bin, "kubectl"), []byte(stub), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "kube-score"), []byte("#!/bin/sh\ncat\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	script, err := filepath.Abs("scripts/kubescore-runner.sh")
	if err != nil {
		t.Fatal(err)
	}
	for ns, want := range map[string]string{
		"demo":  "get pods -n demo -oyaml",
		"":      "get pods --all-namespaces -oyaml",
		"Not_A": "",
	} {
		cmd := exec.Command("bash", script)
		cmd.Dir = t.TempDir()
		cmd.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "ANALYSIS_NAMESPACE=" + ns}
		err := cmd.Run()
		if want == "" {
			if err == nil {
				t.Errorf("namespace %q was accepted", ns)
			}
			continue
		}
		if err != nil {
			t.Fatalf("namespace %q: %v", ns, err)
		}
		report, err := os.ReadFile(filepath.Join(cmd.Dir, "report.json"))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(report), want) {
			t.Errorf("namespace %q: kubectl got %q, want %q", ns, report, want)
		}
	}
}
