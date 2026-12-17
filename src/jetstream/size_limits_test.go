package main

import (
	"errors"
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
		"/pp/v1/proxy/pp/v1/proxy/v2/apps": true,
		"/pp/v1/proxy/x":                   true,
		"/pp/v1/api_keys":                  false,
		"/pp/v1/cf/native/roles":           false,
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
