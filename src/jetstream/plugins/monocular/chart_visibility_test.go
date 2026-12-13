package monocular

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/plugins/monocular/store"
)

func rec(endpoint, version string, latest bool) *store.ChartStoreRecord {
	return &store.ChartStoreRecord{EndpointID: endpoint, Repository: "repo", Name: "c", Version: version, IsLatest: latest}
}

func TestSelectVisibleVersions(t *testing.T) {
	all := []*store.ChartStoreRecord{rec("z-system", "1", true), rec("a-user", "2", true), rec("hidden", "3", true)}
	visible := map[string]*api.CNSIRecord{
		"z-system": {GUID: "z-system"},
		"a-user":   {GUID: "a-user", Creator: "someone"},
	}
	got := selectVisibleVersions(all, visible)
	if len(got) != 1 || got[0].EndpointID != "z-system" {
		t.Fatalf("want the shared endpoint to win, got %+v", got)
	}

	delete(visible, "z-system")
	got = selectVisibleVersions(all, visible)
	if len(got) != 1 || got[0].EndpointID != "a-user" {
		t.Fatalf("want the visible own endpoint, got %+v", got)
	}

	if got := selectVisibleVersions(all, map[string]*api.CNSIRecord{}); len(got) != 0 {
		t.Fatalf("nothing is visible, got %+v", got)
	}
}

func TestFilterVisibleCharts(t *testing.T) {
	all := []*store.ChartStoreRecord{rec("a", "1", true), rec("b", "1", true)}
	got := filterVisibleCharts(all, map[string]*api.CNSIRecord{"b": {GUID: "b"}})
	if len(got) != 1 || got[0].EndpointID != "b" {
		t.Fatalf("got %+v", got)
	}
}

func TestSyncInProgress(t *testing.T) {
	cases := map[string]bool{
		`{"status":"Pending","busy":true}`:       true,
		`{"status":"Synchronizing","busy":true}`: true,
		`{"status":"Synchronized","busy":false}`: false,
		`{"status":"Sync Failed","busy":false}`:  false,
		``:                                       false,
		`{}`:                                     false,
	}
	for in, want := range cases {
		if got := syncInProgress(in); got != want {
			t.Errorf("syncInProgress(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestIsHelmRepository(t *testing.T) {
	if !isHelmRepository(&api.CNSIRecord{CNSIType: "helm", SubType: "repo"}) {
		t.Error("a helm repo is a helm repository")
	}
	if isHelmRepository(&api.CNSIRecord{CNSIType: "helm", SubType: "hub"}) || isHelmRepository(&api.CNSIRecord{CNSIType: "cf"}) {
		t.Error("only helm repo endpoints qualify")
	}
}
