package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/console_config"
	"github.com/labstack/echo/v5"
)

func TestSetupMiddlewareOpensOnceSetupIsSaved(t *testing.T) {
	setupComplete.Store(false)
	t.Cleanup(func() { setupComplete.Store(false) })

	db, err := datastore.GetInMemorySQLLiteConnection()
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	vars := env.NewVarSet()
	vars.AppendSource(console_config.ConfigLookup)
	p := &portalProxy{env: vars, DatabaseConnectionPool: db}
	p.Config.ConsoleConfig = &api.ConsoleConfig{}
	// Startup always sets an auth service before the setup middleware runs.
	if err := p.InitStratosAuthService(api.Remote); err != nil {
		t.Fatalf("auth service: %v", err)
	}

	e := echo.New()
	h := p.SetupMiddleware()(func(c *echo.Context) error { return c.NoContent(http.StatusOK) })
	call := func() int {
		t.Helper()
		rec := httptest.NewRecorder()
		if err := h(e.NewContext(httptest.NewRequest(http.MethodGet, "/pp/v1/cnsis", nil), rec)); err != nil {
			t.Fatalf("handler: %v", err)
		}
		return rec.Code
	}

	if got := call(); got != http.StatusServiceUnavailable {
		t.Fatalf("before setup: status %d, want 503", got)
	}

	repo, err := console_config.NewPostgresConsoleConfigRepository(db)
	if err != nil {
		t.Fatalf("config repository: %v", err)
	}
	uaa, _ := url.Parse("https://uaa.example.com")
	if err := saveConsoleConfig(repo, &api.ConsoleConfig{
		AuthEndpointType:      "remote",
		UAAEndpoint:           uaa,
		AuthorizationEndpoint: uaa,
		ConsoleClient:         "stratos",
		ConsoleAdminScope:     "stratos.admin",
	}); err != nil {
		t.Fatalf("save config: %v", err)
	}
	p.markSetupComplete()

	if got := call(); got != http.StatusOK {
		t.Errorf("after setup: status %d, want 200 without a restart", got)
	}
	if !p.GetConfig().ConsoleConfig.IsSetupComplete() {
		t.Error("after setup the loaded config must be complete, so setup/check and setup/save refuse")
	}
}
