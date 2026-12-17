package main

import (
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	maxJobsEnvVar    = "ANALYSIS_MAX_CONCURRENT_JOBS"
	jobTimeoutEnvVar = "ANALYSIS_JOB_TIMEOUT_MINS"

	defaultMaxJobs    = 8
	defaultJobTimeout = 30 * time.Minute
)

// jobLimits bounds the work the analyzer takes on: how many analyses may run
// at once and how long each may take.
type jobLimits struct {
	maxJobs int
	timeout time.Duration
}

// loadJobLimits reads the limits through lookup. A value that is missing, not
// a whole number or below one gives the default.
func loadJobLimits(lookup func(string) (string, bool)) jobLimits {
	return jobLimits{
		maxJobs: positiveInt(lookup, maxJobsEnvVar, defaultMaxJobs),
		timeout: time.Duration(positiveInt(lookup, jobTimeoutEnvVar, int(defaultJobTimeout/time.Minute))) * time.Minute,
	}
}

func positiveInt(lookup func(string) (string, bool), name string, def int) int {
	val, ok := lookup(name)
	if !ok {
		return def
	}
	n, err := strconv.Atoi(strings.TrimSpace(val))
	if err != nil || n < 1 {
		slog.Warn("ignoring an invalid setting, using the default", "setting", name, "default", def)
		return def
	}
	return n
}

// limitsOrDefault is the analyzer's limits with any unset value defaulted, so
// an Analyzer built without Start still has bounds.
func (a *Analyzer) limitsOrDefault() jobLimits {
	l := a.limits
	if l.maxJobs < 1 {
		l.maxJobs = defaultMaxJobs
	}
	if l.timeout < 1 {
		l.timeout = defaultJobTimeout
	}
	return l
}

// reserveSlot claims one of the places for a running analysis. It reports
// false when all are taken. Every successful call must be paired with one
// releaseSlot.
func (a *Analyzer) reserveSlot() bool {
	a.jobsLock.Lock()
	defer a.jobsLock.Unlock()
	if a.running >= a.limitsOrDefault().maxJobs {
		return false
	}
	a.running++
	return true
}

func (a *Analyzer) releaseSlot() {
	a.jobsLock.Lock()
	defer a.jobsLock.Unlock()
	if a.running > 0 {
		a.running--
	}
}

// loadLimits is the production source of the settings.
func loadLimits() jobLimits { return loadJobLimits(os.LookupEnv) }
