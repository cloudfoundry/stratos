package cloudfoundry

import "testing"

// The paging overrides used to be read by a package-level initialiser, which
// runs before main installs the slog handler: the two lines reporting the
// resolved values were emitted by slog's default logger in the standard log
// package's format, so a LOG_TO_JSON deployment got two unparseable records
// on every boot. They are read from Init instead, through
// resolvePagingConfig.
func TestResolvePagingConfigAppliesTheEnvironment(t *testing.T) {
	original, originalMax := fullPagePerRequest, maxParallelPages
	t.Cleanup(func() { fullPagePerRequest, maxParallelPages = original, originalMax })

	// Nothing may consult the environment before resolvePagingConfig runs, so
	// setting it now must not move the values on its own.
	t.Setenv("STRATOS_CF_PER_PAGE", "250")
	t.Setenv("STRATOS_CF_MAX_PARALLEL_PAGES", "9")
	if fullPagePerRequest != original || maxParallelPages != originalMax {
		t.Fatalf("values changed without resolvePagingConfig: %d, %d", fullPagePerRequest, maxParallelPages)
	}

	resolvePagingConfig()
	if fullPagePerRequest != 250 {
		t.Errorf("fullPagePerRequest = %d, want 250", fullPagePerRequest)
	}
	if maxParallelPages != 9 {
		t.Errorf("maxParallelPages = %d, want 9", maxParallelPages)
	}
}

func TestResolvePagingConfigKeepsTheDefaultOnBadInput(t *testing.T) {
	original, originalMax := fullPagePerRequest, maxParallelPages
	t.Cleanup(func() { fullPagePerRequest, maxParallelPages = original, originalMax })

	t.Setenv("STRATOS_CF_PER_PAGE", "not-a-number")
	t.Setenv("STRATOS_CF_MAX_PARALLEL_PAGES", "0")

	resolvePagingConfig()
	if fullPagePerRequest != defaultPerPage {
		t.Errorf("fullPagePerRequest = %d, want the default %d", fullPagePerRequest, defaultPerPage)
	}
	if maxParallelPages != defaultMaxParallelPages {
		t.Errorf("maxParallelPages = %d, want the default %d", maxParallelPages, defaultMaxParallelPages)
	}
}

func TestMaxDrainPagesSetting(t *testing.T) {
	original := maxDrainPages
	t.Cleanup(func() { maxDrainPages = original })

	t.Setenv("STRATOS_CF_MAX_PAGES", "")
	resolvePagingConfig()
	if maxDrainPages != defaultMaxDrainPages {
		t.Errorf("maxDrainPages = %d, want the default %d", maxDrainPages, defaultMaxDrainPages)
	}
	t.Setenv("STRATOS_CF_MAX_PAGES", "12")
	resolvePagingConfig()
	if maxDrainPages != 12 {
		t.Errorf("maxDrainPages = %d, want 12", maxDrainPages)
	}
}

func TestCheckPagingClampsReportedTotals(t *testing.T) {
	original := maxDrainPages
	t.Cleanup(func() { maxDrainPages = original })
	maxDrainPages = defaultMaxDrainPages

	if hint, err := checkPaging(-5, -1); err != nil || hint != 0 {
		t.Errorf("negative totals = (%d, %v), want (0, nil)", hint, err)
	}
	if hint, err := checkPaging(1<<40, 3); err != nil || hint != maxPreallocRows {
		t.Errorf("huge result count = (%d, %v), want (%d, nil)", hint, err, maxPreallocRows)
	}
	if _, err := checkPaging(10, defaultMaxDrainPages+1); err == nil {
		t.Error("a page count over the limit must be refused")
	}
	if _, err := checkPaging(10, defaultMaxDrainPages); err != nil {
		t.Errorf("a page count at the limit must pass: %v", err)
	}
}
