package kubernetes

import (
	"net/url"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

func repoRecord(guid, endpoint string) *api.CNSIRecord {
	u, _ := url.Parse(endpoint)
	return &api.CNSIRecord{GUID: guid, CNSIType: "helm", SubType: "repo", APIEndpoint: u}
}

func TestWithRepositoryCredentials(t *testing.T) {
	chart := func(s string) *url.URL { u, _ := url.Parse(s); return u }
	hub := repoRecord("h", "https://user:hub@charts.example.com/")
	hub.SubType = "hub"
	repos := []*api.CNSIRecord{
		repoRecord("b", "https://beta:pw2@charts.example.com/"),
		repoRecord("a", "https://alpha:pw1@charts.example.com/team"),
		repoRecord("c", "https://open.example.com/"),
		hub,
	}

	for name, tc := range map[string]struct{ in, want string }{
		"longest path prefix wins":        {"https://charts.example.com/team/x-1.0.0.tgz", "https://alpha:pw1@charts.example.com/team/x-1.0.0.tgz"},
		"another path takes the host's":   {"https://charts.example.com/other/x.tgz", "https://beta:pw2@charts.example.com/other/x.tgz"},
		"a repository without a user":     {"https://open.example.com/x.tgz", "https://open.example.com/x.tgz"},
		"another host gets nothing":       {"https://elsewhere.example.com/team/x.tgz", "https://elsewhere.example.com/team/x.tgz"},
		"another scheme gets nothing":     {"http://charts.example.com/team/x.tgz", "http://charts.example.com/team/x.tgz"},
		"host compare ignores case":       {"https://CHARTS.example.com/team/x.tgz", "https://alpha:pw1@CHARTS.example.com/team/x.tgz"},
		"a sibling folder is not a match": {"https://charts.example.com/teammate/x.tgz", "https://beta:pw2@charts.example.com/teammate/x.tgz"},
	} {
		if got := withRepositoryCredentials(chart(tc.in), repos).String(); got != tc.want {
			t.Errorf("%s: got %q, want %q", name, got, tc.want)
		}
	}
}
