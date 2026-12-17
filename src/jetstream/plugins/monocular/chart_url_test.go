package monocular

import (
	"net/url"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/plugins/monocular/store"
)

func TestChartURLForClientTakesOutTheRepositoryCredentials(t *testing.T) {
	repoURL, _ := url.Parse("https://user:secret@charts.example.com/stable")
	p := &hubProxy{records: map[string]api.CNSIRecord{
		"repo":  {GUID: "repo", CNSIType: "helm", SubType: "repo", APIEndpoint: repoURL},
		"plain": {GUID: "plain", CNSIType: "helm", SubType: "repo", APIEndpoint: &url.URL{Scheme: "https", Host: "charts.example.com"}},
	}}
	m := &Monocular{portalProxy: p}

	for name, tc := range map[string]struct{ endpoint, in, want string }{
		"the repository's own credentials are removed":  {"repo", "https://user:secret@charts.example.com/stable/x-1.tgz", "https://charts.example.com/stable/x-1.tgz"},
		"other credentials in the URL are left":         {"repo", "https://pub:key@charts.example.com/stable/x-1.tgz", "https://pub:key@charts.example.com/stable/x-1.tgz"},
		"another host is left":                          {"repo", "https://user:secret@cdn.example.com/x-1.tgz", "https://user:secret@cdn.example.com/x-1.tgz"},
		"a URL without credentials is unchanged":        {"repo", "https://charts.example.com/stable/x-1.tgz", "https://charts.example.com/stable/x-1.tgz"},
		"a repository without credentials is unchanged": {"plain", "https://user:secret@charts.example.com/x-1.tgz", "https://user:secret@charts.example.com/x-1.tgz"},
		"an unknown endpoint is unchanged":              {"gone", "https://user:secret@charts.example.com/x-1.tgz", "https://user:secret@charts.example.com/x-1.tgz"},
	} {
		got := m.chartURLForClient(&store.ChartStoreRecord{EndpointID: tc.endpoint, ChartURL: tc.in})
		if got != tc.want {
			t.Errorf("%s: got %q, want %q", name, got, tc.want)
		}
	}
}

// The store keeps the full URL: only the copy sent to the browser changes.
func TestChartURLForClientDoesNotChangeTheRecord(t *testing.T) {
	repoURL, _ := url.Parse("https://user:secret@charts.example.com/")
	p := &hubProxy{records: map[string]api.CNSIRecord{"repo": {GUID: "repo", APIEndpoint: repoURL}}}
	m := &Monocular{portalProxy: p}
	rec := &store.ChartStoreRecord{EndpointID: "repo", ChartURL: "https://user:secret@charts.example.com/x.tgz"}
	if v := m.translateToChartVersion(rec, nil); v.URLs[0] != "https://charts.example.com/x.tgz" {
		t.Errorf("URL sent = %q", v.URLs[0])
	}
	if rec.ChartURL != "https://user:secret@charts.example.com/x.tgz" {
		t.Errorf("the record was changed: %q", rec.ChartURL)
	}
}
