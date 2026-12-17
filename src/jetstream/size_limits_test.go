package main

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/labstack/echo/v5"
)

func TestSizeLimitSettingsDefaultAndOverride(t *testing.T) {
	// Unset: the accessors fall back to the defaults.
	var pc api.PortalConfig
	loaded, err := loadPortalConfig(pc, env.NewVarSet())
	if err != nil {
		t.Fatal(err)
	}
	if loaded.MaxProxyRequestBytes() != api.DefaultProxyMaxRequestBytes ||
		loaded.MaxProxyResponseBytes() != api.DefaultProxyMaxResponseBytes ||
		int64(loaded.MaxProxyEndpoints()) != api.DefaultProxyMaxEndpointsPerCall ||
		loaded.MaxJSONBodyBytes() != api.DefaultAPIMaxJSONBodyBytes {
		t.Errorf("defaults not applied: %+v", loaded)
	}

	loaded, err = loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"PROXY_MAX_REQUEST_BODY_BYTES":    "11",
		"PROXY_MAX_RESPONSE_BODY_BYTES":   "22",
		"PROXY_MAX_ENDPOINTS_PER_REQUEST": "3",
		"API_MAX_JSON_BODY_BYTES":         "44",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if loaded.MaxProxyRequestBytes() != 11 || loaded.MaxProxyResponseBytes() != 22 ||
		loaded.MaxProxyEndpoints() != 3 || loaded.MaxJSONBodyBytes() != 44 {
		t.Errorf("overrides not read: %+v", loaded)
	}
}

func TestGetRequestPartsRefusesAnOversizedBody(t *testing.T) {
	e := echo.New()
	req := httptest.NewRequest("POST", "/x", strings.NewReader("0123456789"))
	ctx := e.NewContext(req, httptest.NewRecorder())

	if _, body, err := getRequestParts(ctx, 10); err != nil || len(body) != 10 {
		t.Fatalf("a body at the limit = (%d bytes, %v), want it read", len(body), err)
	}
	req = httptest.NewRequest("POST", "/x", strings.NewReader("0123456789"))
	ctx = e.NewContext(req, httptest.NewRecorder())
	_, _, err := getRequestParts(ctx, 9)
	var he *echo.HTTPError
	if err == nil || !errors.As(err, &he) || he.Code != 413 {
		t.Fatalf("err = %v, want a 413", err)
	}
}

func TestDedupeEndpoints(t *testing.T) {
	got := dedupeEndpoints([]string{"a", "b", "a", "a", "c", "b"})
	if strings.Join(got, ",") != "a,b,c" {
		t.Errorf("got %v", got)
	}
}

func TestJSONBodyLimitSkipsTheProxyRoutes(t *testing.T) {
	e := echo.New()
	for path, want := range map[string]bool{
		"/pp/v1/proxy/pp/v1/proxy/v2/apps":      true,
		"/pp/v1/proxy/x":                        true,
		"/api/v1/proxy/uuid/v3/apps":            true,
		"/api/v1/endpoints/certificates/decode": false,
		"/pp/v1/api_keys":                       false,
		"/pp/v1/cf/native/roles":                false,
	} {
		ctx := e.NewContext(httptest.NewRequest("POST", path, nil), httptest.NewRecorder())
		if got := jsonBodyLimitSkipper(ctx); got != want {
			t.Errorf("skipper(%s) = %v, want %v", path, got, want)
		}
	}
}

func TestCSPForwardLimitSetting(t *testing.T) {
	loaded, err := loadPortalConfig(api.PortalConfig{}, env.NewVarSet())
	if err != nil {
		t.Fatal(err)
	}
	if loaded.MaxCSPForwards() != 16 {
		t.Errorf("default = %d, want 16", loaded.MaxCSPForwards())
	}
	loaded, err = loadPortalConfig(api.PortalConfig{}, env.NewVarSet(env.WithMapLookup(map[string]string{
		"CONSOLE_CSP_FORWARD_MAX_CONCURRENT": "2",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if loaded.MaxCSPForwards() != 2 {
		t.Errorf("override = %d, want 2", loaded.MaxCSPForwards())
	}
}

// The small-body limit applies to the /api/v1 routes as well as the session
// routes, and the proxy keeps its own limit.
func TestJSONBodyLimitOnTheAPIRoutes(t *testing.T) {
	pp := &portalProxy{}
	pp.Config.APIMaxJSONBodyBytes = 16
	e := echo.New()
	read := func(c *echo.Context) error {
		if _, err := io.ReadAll(c.Request().Body); err != nil {
			return err
		}
		return c.NoContent(http.StatusOK)
	}
	g := e.Group("/api/v1")
	g.Use(pp.jsonBodyLimit())
	g.POST("/endpoints", read)
	g.POST("/proxy/x", read)

	send := func(path string) int {
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest("POST", path, strings.NewReader(strings.Repeat("a", 100))))
		return rec.Code
	}
	if code := send("/api/v1/endpoints"); code != http.StatusRequestEntityTooLarge {
		t.Errorf("over-limit body on an API route: %d, want 413", code)
	}
	if code := send("/api/v1/proxy/x"); code != http.StatusOK {
		t.Errorf("over-limit body on the proxy route: %d, want 200", code)
	}
}
