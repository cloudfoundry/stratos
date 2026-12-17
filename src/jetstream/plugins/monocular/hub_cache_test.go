package monocular

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
)

type hubProxy struct {
	api.PortalProxy
	cfg      api.PortalConfig
	records  map[string]api.CNSIRecord
	visibles []*api.CNSIRecord
}

func (p *hubProxy) GetConfig() *api.PortalConfig { return &p.cfg }
func (p *hubProxy) GetCNSIRecord(guid string) (api.CNSIRecord, error) {
	r, ok := p.records[guid]
	if !ok {
		return r, os.ErrNotExist
	}
	return r, nil
}
func (p *hubProxy) ListVisibleEndpoints(*echo.Context) ([]*api.CNSIRecord, error) {
	return p.visibles, nil
}

func TestRequireHubEndpoint(t *testing.T) {
	hub := api.CNSIRecord{GUID: "hub", CNSIType: "helm", SubType: "hub"}
	repo := api.CNSIRecord{GUID: "repo", CNSIType: "helm", SubType: "repo"}
	p := &hubProxy{
		cfg:      api.PortalConfig{PluginConfig: map[string]string{artifactHubDisabled: "false"}},
		records:  map[string]api.CNSIRecord{"hub": hub, "repo": repo},
		visibles: []*api.CNSIRecord{&hub, &repo},
	}
	m := &Monocular{portalProxy: p}

	if err := m.requireHubEndpoint(nil, "hub"); err != nil {
		t.Errorf("a visible hub endpoint should pass: %v", err)
	}
	if err := m.requireHubEndpoint(nil, "repo"); err == nil {
		t.Error("a repository endpoint is not a hub endpoint")
	}
	if err := m.requireHubEndpoint(nil, "nope"); err == nil {
		t.Error("an unknown endpoint must be refused")
	}
	p.cfg.PluginConfig[artifactHubDisabled] = "true"
	if err := m.requireHubEndpoint(nil, "hub"); err == nil {
		t.Error("the hub routes must honour the disabled switch")
	}
}

func TestDeleteCacheForEndpointStaysInCache(t *testing.T) {
	root := t.TempDir()
	cache := filepath.Join(root, "cache")
	keep := filepath.Join(root, "keep")
	for _, d := range []string{cache, keep} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	m := &Monocular{CacheFolder: cache}
	if err := m.deleteCacheForEndpoint("../keep"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(keep); err != nil {
		t.Errorf("a folder outside the cache was removed: %v", err)
	}
}

func TestRemoveOrphanCacheFolders(t *testing.T) {
	cache := t.TempDir()
	const (
		kept     = "11111111-2222-3333-4444-555555555555"
		orphan   = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
		notGUID  = "keep-me"
		someFile = "aaaaaaaa-bbbb-cccc-dddd-ffffffffffff"
	)
	for _, d := range []string{kept, orphan, notGUID} {
		if err := os.MkdirAll(filepath.Join(cache, d, "chart_1.0"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(cache, someFile), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	m := &Monocular{CacheFolder: cache}
	m.removeOrphanCacheFolders(map[string]bool{kept: true})

	for name, want := range map[string]bool{kept: true, orphan: false, notGUID: true, someFile: true} {
		_, err := os.Stat(filepath.Join(cache, name))
		if (err == nil) != want {
			t.Errorf("%s: exists = %v, want %v", name, err == nil, want)
		}
	}
}
