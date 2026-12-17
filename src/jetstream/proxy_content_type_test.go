package main

import (
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
)

func TestProxiedContentType(t *testing.T) {
	cases := map[string]string{
		"application/json":                "application/json",
		"application/json; charset=utf-8": "application/json; charset=utf-8",
		"application/vnd.api+json":        "application/vnd.api+json",
		"text/plain; charset=utf-8":       "text/plain; charset=utf-8",
		"application/pdf":                 "application/pdf",
		"application/postscript":          "application/postscript",
		"image/png":                       "image/png",
		"video/mp4":                       "video/mp4",
		"font/woff2":                      "font/woff2",
		"application/zip":                 "application/zip",
		"text/html":                       "",
		"TEXT/HTML; charset=utf-8":        "",
		"application/xhtml+xml":           "",
		"image/svg+xml":                   "",
		"text/xml":                        "",
		"application/xml":                 "",
		"text/javascript":                 "",
		"":                                "",
		"not a type":                      "",
	}
	for declared, want := range cases {
		if got := proxiedContentType(declared, ""); got != want {
			t.Errorf("proxiedContentType(%q) = %q, want %q", declared, got, want)
		}
	}
	if got := proxiedContentType("application/xml", " Application/XML ,text/xml"); got != "application/xml" {
		t.Errorf("an extra type was not passed on: %q", got)
	}
}

func sendPassthrough(t *testing.T, pp *portalProxy, body, contentType string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("x-cap-passthrough", "true")
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	res := &api.CNSIRequest{StatusCode: 200, Response: []byte(body), ResponseContentType: contentType}
	if err := pp.SendProxiedResponse(c, map[string]*api.CNSIRequest{"x": res}); err != nil {
		t.Fatal(err)
	}
	return rec
}

func TestPassthroughKeepsSafeTypesAndRelabelsTheRest(t *testing.T) {
	pp := &portalProxy{}

	rec := sendPassthrough(t, pp, "<html><script>1</script></html>", "text/html; charset=utf-8")
	if got := rec.Header().Get("Content-Type"); got != "application/octet-stream" {
		t.Errorf("html: Content-Type = %q", got)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Content-Security-Policy") == "" {
		t.Errorf("html: missing nosniff or CSP: %v", rec.Header())
	}

	rec = sendPassthrough(t, pp, "<html>", "")
	if got := rec.Header().Get("Content-Type"); got != "application/octet-stream" {
		t.Errorf("no type: Content-Type = %q", got)
	}

	rec = sendPassthrough(t, pp, `{"a":1}`, "application/json")
	if got := rec.Header().Get("Content-Type"); got != "application/json" {
		t.Errorf("json: Content-Type = %q", got)
	}

	rec = sendPassthrough(t, pp, "%PDF-1.7", "application/pdf")
	if got := rec.Header().Get("Content-Type"); got != "application/pdf" {
		t.Errorf("pdf: Content-Type = %q", got)
	}
	if rec.Header().Get("Content-Security-Policy") != "" {
		t.Errorf("pdf: a sandbox policy would stop the viewer")
	}

	rec = sendPassthrough(t, pp, "", "text/html")
	if got := rec.Header().Get("Content-Type"); got != "" {
		t.Errorf("empty body: Content-Type = %q, want none", got)
	}
}

func TestProxyExtraContentTypesSetting(t *testing.T) {
	var pc api.PortalConfig
	loaded, err := loadPortalConfig(pc, env.NewVarSet())
	if err != nil {
		t.Fatal(err)
	}
	if loaded.ProxyExtraContentTypes != "" {
		t.Errorf("default = %q, want empty", loaded.ProxyExtraContentTypes)
	}
	loaded, err = loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"PROXY_EXTRA_RESPONSE_CONTENT_TYPES": "application/xml",
	})))
	if err != nil {
		t.Fatal(err)
	}
	pp := &portalProxy{Config: loaded}
	rec := sendPassthrough(t, pp, "<a/>", "application/xml")
	if got := rec.Header().Get("Content-Type"); got != "application/xml" {
		t.Errorf("extra type: Content-Type = %q", got)
	}
}
