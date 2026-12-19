package main

import (
	"slices"
	"strings"
	"testing"
)

// popeye exits with 1 when it finds an error in the cluster, which the server
// would take for a failed run and throw the report away.
func TestPopeyeFindingsAreNotAFailedRun(t *testing.T) {
	for _, ns := range []string{"", "demo"} {
		if args := popeyeArgs("config", ns); !slices.Contains(args, "--force-exit-zero") {
			t.Errorf("namespace %q: popeye runs without --force-exit-zero: %v", ns, args)
		}
	}
}

// popeye's check of the namespaces reads the pods of the whole cluster into
// the store all its checks share, so a report on one namespace leaves it out.
func TestPopeyeNamespaceScope(t *testing.T) {
	all := popeyeArgs("config", "")
	if !slices.Contains(all, "-A") || slices.Contains(all, "--sections") {
		t.Errorf("cluster analysis: popeye arguments are %v", all)
	}

	args := popeyeArgs("config", "demo")
	if i := slices.Index(args, "-n"); i < 0 || args[i+1] != "demo" || slices.Contains(args, "-A") {
		t.Errorf("namespace analysis: popeye arguments are %v", args)
	}
	i := slices.Index(args, "--sections")
	if i < 0 {
		t.Fatalf("namespace analysis: popeye runs every check: %v", args)
	}
	sections := strings.Split(args[i+1], ",")
	if !slices.Contains(sections, "pods") || slices.Contains(sections, "namespaces") {
		t.Errorf("namespace analysis: popeye checks %v", sections)
	}
}
