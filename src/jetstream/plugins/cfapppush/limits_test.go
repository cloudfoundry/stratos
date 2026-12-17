package cfapppush

import (
	"strings"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestLoadUploadLimitsDefaultsAndOverrides(t *testing.T) {
	if got := loadUploadLimits(env.NewVarSet()); got != defaultUploadLimits() {
		t.Errorf("unset = %+v, want the defaults %+v", got, defaultUploadLimits())
	}
	got := loadUploadLimits(env.NewVarSet(env.WithMapLookup(map[string]string{
		MaxMessageBytesEnvVar:   "10",
		MaxUploadFilesEnvVar:    "20",
		MaxUploadBytesEnvVar:    "30",
		UploadTimeoutMinsEnvVar: "4",
		GitTimeoutMinsEnvVar:    "2",
		GitMaxRedirectsEnvVar:   "7",
	})))
	want := uploadLimits{MaxMessageBytes: 10, MaxFiles: 20, MaxBytes: 30, Timeout: 4 * time.Minute, GitTimeout: 2 * time.Minute, GitMaxRedirects: 7}
	if got != want {
		t.Errorf("overrides = %+v, want %+v", got, want)
	}
}

func TestByteBudgetCopyWithin(t *testing.T) {
	var sb strings.Builder
	b := &byteBudget{left: 5}
	if err := b.copyWithin(&sb, strings.NewReader("12345")); err != nil {
		t.Fatalf("a copy that fits failed: %v", err)
	}
	if err := b.copyWithin(&sb, strings.NewReader("x")); err != errUploadTooLarge {
		t.Fatalf("a copy over the budget = %v, want errUploadTooLarge", err)
	}
}

func TestUnarchiveRefusesTooManyEntriesAndBytes(t *testing.T) {
	src := writeZip(t, map[string]string{"a": "1", "b": "2", "c": "3"})

	lim := defaultUploadLimits()
	lim.MaxFiles = 2
	if err := unarchive(src, t.TempDir(), lim); err == nil {
		t.Error("an archive over the entry limit must be refused")
	}

	lim = defaultUploadLimits()
	lim.MaxBytes = 2
	if err := unarchive(src, t.TempDir(), lim); err == nil {
		t.Error("an archive over the byte limit must be refused")
	}
}

func TestGitCommandTimesOut(t *testing.T) {
	v := &vcsCmd{name: "Sleeper", cmd: "sleep", timeout: 100 * time.Millisecond}
	start := time.Now()
	_, err := v.run1(t.TempDir(), "5", nil, false)
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("err = %v, want a timeout", err)
	}
	if time.Since(start) > 3*time.Second {
		t.Error("the command was not stopped at the deadline")
	}
}
