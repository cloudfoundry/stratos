package main

import (
	"slices"
	"strings"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
)

// DO NOT DELETE - this is necessary for thr HTTP Client used during unit tests
func init() {
	initializeHTTPClients(10, 10, 10)
}

/* type echoContextMock struct{}

func (e *echoContextMock) Deadline() (deadline time.Time, ok bool)             { return time.Time{}, false }
func (e *echoContextMock) Done() <-chan struct{}                               { return nil }
func (e *echoContextMock) Err() error                                          { return nil }
func (e *echoContextMock) Value(key interface{}) interface{}                   { return nil }
func (e *echoContextMock) NetContext() netContext.Context                      { return nil }
func (e *echoContextMock) SetNetContext(netContext.Context)                    {}
func (e *echoContextMock) Request() engine.Request                             { return nil }
func (e *echoContextMock) Response() engine.Response                           { return nil }
func (e *echoContextMock) Path() string                                        { return "" }
func (e *echoContextMock) P(int) string                                        { return "" }
func (e *echoContextMock) Param(string) string                                 { return "" }
func (e *echoContextMock) ParamNames() []string                                { return nil }
func (e *echoContextMock) QueryParam(string) string                            { return "" }
func (e *echoContextMock) QueryParams() map[string][]string                    { return nil }
func (e *echoContextMock) FormValue(string) string                             { return "" }
func (e *echoContextMock) FormParams() map[string][]string                     { return nil }
func (e *echoContextMock) FormFile(string) (*multipart.FileHeader, error)      { return nil, nil }
func (e *echoContextMock) MultipartForm() (*multipart.Form, error)             { return nil, nil }
func (e *echoContextMock) Get(string) interface{}                              { return nil }
func (e *echoContextMock) Set(string, interface{})                             {}
func (e *echoContextMock) Bind(interface{}) error                              { return nil }
func (e *echoContextMock) Render(int, string, interface{}) error               { return nil }
func (e *echoContextMock) HTML(int, string) error                              { return nil }
func (e *echoContextMock) String(int, string) error                            { return nil }
func (e *echoContextMock) JSON(int, interface{}) error                         { return nil }
func (e *echoContextMock) JSONBlob(int, []byte) error                          { return nil }
func (e *echoContextMock) JSONP(int, string, interface{}) error                { return nil }
func (e *echoContextMock) XML(int, interface{}) error                          { return nil }
func (e *echoContextMock) XMLBlob(int, []byte) error                           { return nil }
func (e *echoContextMock) File(string) error                                   { return nil }
func (e *echoContextMock) Attachment(io.ReadSeeker, string) error              { return nil }
func (e *echoContextMock) NoContent(int) error                                 { return nil }
func (e *echoContextMock) Redirect(int, string) error                          { return nil }
func (e *echoContextMock) Error(err error)                                     {}
func (e *echoContextMock) Handler() echo.HandlerFunc                           { return nil }
func (e *echoContextMock) Logger() *log.Logger                                 { return nil }
func (e *echoContextMock) Echo() *echo.Echo                                    { return nil }
func (e *echoContextMock) ServeContent(io.ReadSeeker, string, time.Time) error { return nil }
func (e *echoContextMock) Object() *echo.Context                               { return nil }
func (e *echoContextMock) Reset(engine.Request, engine.Response)               {}

*/

func TestLoadPortalConfig(t *testing.T) {
	var pc api.PortalConfig

	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"HTTP_CLIENT_TIMEOUT_IN_SECS":          "10",
		"HTTP_CLIENT_TIMEOUT_MUTATING_IN_SECS": "35",
		"SKIP_SSL_VALIDATION":                  "true",
		"CONSOLE_PROXY_TLS_ADDRESS":            ":8080",
		"CONSOLE_CLIENT":                       "portal-proxy",
		"CONSOLE_CLIENT_SECRET":                "ohsosecret!",
		"CF_CLIENT":                            "portal-proxy",
		"CF_CLIENT_SECRET":                     "ohsosecret!",
		"UAA_ENDPOINT":                         "https://login.cf.org.com:443",
		"ALLOWED_ORIGINS":                      "https://localhost,https://127.0.0.1",
		"SESSION_STORE_SECRET":                 "cookiesecret",
	})))

	if err != nil {
		t.Errorf("Unable to load portal config from env vars: %v", err)
	}

	if result.HTTPClientTimeoutInSecs != 10 {
		t.Error("Unable to get HTTPClientTimeoutInSecs from config")
	}

	if result.HTTPClientTimeoutMutatingInSecs != 35 {
		t.Error("Unable to get HTTPClientTimeoutMutatingInSecs from config")
	}

	if result.TLSAddress != ":8080" {
		t.Error("Unable to get TLSAddress from config")
	}

	if result.CFClient != "portal-proxy" {
		t.Error("Unable to get CFClient from config")
	}

	if result.CFClientSecret != "ohsosecret!" {
		t.Error("Unable to get CFClientSecret from config")
	}

	if len(result.AllowedOrigins) != 2 {
		t.Error("Unable to get 2 AllowedOrigins from config")
	}

	if result.AllowedOrigins[0] != "https://localhost" {
		t.Error("Unable to get first AllowedOrigin from config")
		t.Error(result.AllowedOrigins[0])
	}

	if result.AllowedOrigins[1] != "https://127.0.0.1" {
		t.Error("Unable to get second AllowedOrigin from config")
		t.Error(result.AllowedOrigins[1])
	}

	if result.SessionStoreSecret != "cookiesecret" {
		t.Error("Unable to get SessionStoreSecret from config")
	}

	// CSP is on by default: CONSOLE_CSP is not supplied above, so the built-in
	// policy applies. Opting out takes an explicit off-value. The resolved
	// policy carries the reporting directive, which is appended at load time.
	if result.CSPPolicy != policyWithReporting(defaultCSPPolicy) {
		t.Errorf("Expected the default CSP policy when CONSOLE_CSP unset, got: %q", result.CSPPolicy)
	}
}

func TestLoadPortalConfigDefaultCSP(t *testing.T) {
	var pc api.PortalConfig

	// "default" and "on" both opt into the built-in default policy.
	for _, val := range []string{"default", "Default", "on", "ON"} {
		result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
			"CONSOLE_CSP": val,
		})))
		if err != nil {
			t.Fatalf("Unable to load portal config for CONSOLE_CSP=%q: %v", val, err)
		}
		if result.CSPPolicy != policyWithReporting(defaultCSPPolicy) {
			t.Errorf("Expected default CSP policy for CONSOLE_CSP=%q, got %q", val, result.CSPPolicy)
		}
	}
}

func TestLoadPortalConfigCustomCSP(t *testing.T) {
	var pc api.PortalConfig
	const custom = "default-src 'self'"

	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"CONSOLE_CSP": custom,
	})))
	if err != nil {
		t.Fatalf("Unable to load portal config: %v", err)
	}
	// A custom policy is used as given except for the reporting directive,
	// which is appended to it too — see policyWithReporting.
	if result.CSPPolicy != policyWithReporting(custom) {
		t.Errorf("Expected custom CSP policy %q, got %q", policyWithReporting(custom), result.CSPPolicy)
	}
}

func TestLoadPortalConfigOptOutCSP(t *testing.T) {
	var pc api.PortalConfig

	// Explicit off-values normalize to "" so a well-meaning CONSOLE_CSP=off
	// never leaks as a literal Content-Security-Policy header value.
	for _, val := range []string{"off", "OFF", "none", "None", "false", "disabled"} {
		result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
			"CONSOLE_CSP": val,
		})))
		if err != nil {
			t.Fatalf("Unable to load portal config for CONSOLE_CSP=%q: %v", val, err)
		}
		if result.CSPPolicy != "" {
			t.Errorf("Expected CONSOLE_CSP=%q to disable CSP (empty), got %q", val, result.CSPPolicy)
		}
	}
}

func TestLoadDatabaseConfig(t *testing.T) {
	var dc datastore.DatabaseConfig

	_, err := loadDatabaseConfig(dc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"DB_USER":                    "console",
		"DB_PASSWORD":                "console",
		"DB_DATABASE_NAME":           "console-db",
		"DB_HOST":                    "localhost",
		"DB_PORT":                    "5432",
		"DB_CONNECT_TIMEOUT_IN_SECS": "5",
		"DB_SSL_MODE":                "false",
	})))

	if err != nil {
		t.Errorf("Unable to load database config from env vars: %v", err)
	}
}

func TestLoadDatabaseConfigWithInvalidSSLMode(t *testing.T) {
	var dc datastore.DatabaseConfig

	_, err := loadDatabaseConfig(dc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"DB_USER":           "console",
		"DB_PASSWORD":       "console",
		"DB_DATABASE_NAME":  "console-db",
		"DB_HOST":           "localhost",
		"DB_PORT":           "5432",
		"DATABASE_PROVIDER": "pgsql",
		"DB_SSL_MODE":       "invalid.ssl.mode",
	})))

	if err == nil {
		t.Errorf("Unexpected success - should not be able to load database configs with an invalid SSL Mode specified.")
	}
}

// HSTS is the mirror image of CSP: same vocabulary, opposite default. Nothing
// is asserted about the operator's domain unless they ask for it.
func TestLoadPortalConfigHSTSIsOffByDefault(t *testing.T) {
	var pc api.PortalConfig

	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{})))
	if err != nil {
		t.Fatalf("Unable to load portal config: %v", err)
	}
	if result.HSTSPolicy != "" {
		t.Errorf("Expected no HSTS policy when CONSOLE_HSTS unset, got %q", result.HSTSPolicy)
	}
}

func TestLoadPortalConfigHSTSOnValues(t *testing.T) {
	var pc api.PortalConfig

	for _, val := range []string{"on", "ON", "default", "Default"} {
		result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
			"CONSOLE_HSTS": val,
		})))
		if err != nil {
			t.Fatalf("Unable to load portal config for CONSOLE_HSTS=%q: %v", val, err)
		}
		if result.HSTSPolicy != defaultHSTSPolicy {
			t.Errorf("Expected default HSTS policy for CONSOLE_HSTS=%q, got %q", val, result.HSTSPolicy)
		}
	}
}

// The off-values must normalize to empty, or a well-meaning CONSOLE_HSTS=off
// ships as a literal Strict-Transport-Security: off header.
func TestLoadPortalConfigHSTSOffValues(t *testing.T) {
	var pc api.PortalConfig

	for _, val := range []string{"off", "OFF", "none", "false", "disabled"} {
		result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
			"CONSOLE_HSTS": val,
		})))
		if err != nil {
			t.Fatalf("Unable to load portal config for CONSOLE_HSTS=%q: %v", val, err)
		}
		if result.HSTSPolicy != "" {
			t.Errorf("Expected no HSTS policy for CONSOLE_HSTS=%q, got %q", val, result.HSTSPolicy)
		}
	}
}

func TestLoadPortalConfigCustomHSTS(t *testing.T) {
	var pc api.PortalConfig
	const custom = "max-age=300"

	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"CONSOLE_HSTS": custom,
	})))
	if err != nil {
		t.Fatalf("Unable to load portal config: %v", err)
	}
	if result.HSTSPolicy != custom {
		t.Errorf("Expected the custom HSTS policy verbatim, got %q", result.HSTSPolicy)
	}
}

// CONSOLE_CSP_GIT_HOSTS adds the deploy wizard's Git hosts to the built-in
// policy: connect-src so the browser may call them, img-src so their avatars
// show. Nothing else in the policy moves.
func TestLoadPortalConfigCSPGitHosts(t *testing.T) {
	var pc api.PortalConfig
	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"CONSOLE_CSP_GIT_HOSTS": "https://api.github.com, https://git.example.com:8443/",
	})))
	if err != nil {
		t.Fatalf("Unable to load portal config: %v", err)
	}
	for _, directive := range []string{"connect-src", "img-src"} {
		sources := directiveSources(t, result.CSPPolicy, directive)
		for _, host := range []string{"https://api.github.com", "https://git.example.com:8443"} {
			if !slices.Contains(sources, host) {
				t.Errorf("%s must allow %s: %v", directive, host, sources)
			}
		}
	}
	for _, directive := range strings.Split(policyWithReporting(defaultCSPPolicy), "; ") {
		if strings.HasPrefix(directive, "connect-src ") || strings.HasPrefix(directive, "img-src ") {
			continue
		}
		if !strings.Contains(result.CSPPolicy, directive) {
			t.Errorf("only connect-src and img-src may change, lost %q: %q", directive, result.CSPPolicy)
		}
	}
}

// A custom CONSOLE_CSP is used verbatim, so the setting cannot apply to it.
func TestLoadPortalConfigCSPGitHostsIgnoredWithCustomPolicy(t *testing.T) {
	var pc api.PortalConfig
	const custom = "default-src 'self'"
	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"CONSOLE_CSP":           custom,
		"CONSOLE_CSP_GIT_HOSTS": "https://api.github.com",
	})))
	if err != nil {
		t.Fatalf("Unable to load portal config: %v", err)
	}
	if result.CSPPolicy != policyWithReporting(custom) {
		t.Errorf("a custom policy must stay as given, got %q", result.CSPPolicy)
	}
}

// Each entry is written into the policy header, so anything but a bare https
// origin is refused rather than spliced in: a ';' would start a directive of
// its own.
func TestLoadPortalConfigCSPGitHostsRefusesNonOrigins(t *testing.T) {
	var pc api.PortalConfig
	for _, val := range []string{
		"http://git.example.com",
		"git.example.com",
		"https://",
		"https://git.example.com/api/v4",
		"https://git.example.com; script-src *",
		"https://'unsafe-inline'",
		"https://git example.com",
		"https://user@git.example.com",
		"https://git.example.com?x=1",
		"*",
	} {
		_, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
			"CONSOLE_CSP_GIT_HOSTS": val,
		})))
		if err == nil || !strings.Contains(err.Error(), "CONSOLE_CSP_GIT_HOSTS") {
			t.Errorf("CONSOLE_CSP_GIT_HOSTS=%q must be refused with an error naming the setting, got %v", val, err)
		}
	}
}

// gitlab.com is already a built-in avatar host, and listing it for the wizard
// must not name it twice in img-src.
func TestLoadPortalConfigCSPGitHostsNamesEachSourceOnce(t *testing.T) {
	var pc api.PortalConfig
	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"CONSOLE_CSP_GIT_HOSTS": "https://api.github.com,https://gitlab.com,https://gitlab.com",
	})))
	if err != nil {
		t.Fatalf("Unable to load portal config: %v", err)
	}
	for _, directive := range []string{"connect-src", "img-src"} {
		sources := directiveSources(t, result.CSPPolicy, directive)
		seen := map[string]bool{}
		for _, source := range sources {
			if seen[source] {
				t.Errorf("%s names %s twice: %v", directive, source, sources)
			}
			seen[source] = true
		}
	}
}

// ASYNC_JOB_TRACKING_LIMIT_IN_MINS is applied once, at load: unset is the
// default, and an explicit 0 is under a minute like any other, so 1.
func TestLoadPortalConfigJobTrackingLimit(t *testing.T) {
	var pc api.PortalConfig
	for _, c := range []struct {
		value string
		set   bool
		want  int
	}{
		{"", false, 60},
		{"0", true, 1},
		{"-5", true, 1},
		{"90", true, 90},
		{"5000", true, 360},
	} {
		vars := map[string]string{}
		if c.set {
			vars["ASYNC_JOB_TRACKING_LIMIT_IN_MINS"] = c.value
		}
		result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(vars)))
		if err != nil {
			t.Fatalf("loadPortalConfig(%q): %v", c.value, err)
		}
		if result.AsyncJobTrackingLimitMins != c.want {
			t.Errorf("ASYNC_JOB_TRACKING_LIMIT_IN_MINS=%q (set %v): got %d, want %d",
				c.value, c.set, result.AsyncJobTrackingLimitMins, c.want)
		}
	}
}

// A value that does not parse stops startup, as for any setting, and the
// error names the setting so the operator knows which one to fix.
func TestLoadPortalConfigNamesABadSetting(t *testing.T) {
	var pc api.PortalConfig
	_, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"ASYNC_JOB_TRACKING_LIMIT_IN_MINS": "ten",
	})))
	if err == nil || !strings.Contains(err.Error(), "ASYNC_JOB_TRACKING_LIMIT_IN_MINS") {
		t.Fatalf("expected an error naming ASYNC_JOB_TRACKING_LIMIT_IN_MINS, got %v", err)
	}
}

// API_HOST_OVERRIDES defaults to the autoscaler host label and can be
// replaced by the operator.
func TestLoadPortalConfigAPIHostOverrides(t *testing.T) {
	var pc api.PortalConfig
	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{})))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.APIHostOverrides) != 1 || result.APIHostOverrides[0] != "autoscaler" {
		t.Errorf("default: got %v, want [autoscaler]", result.APIHostOverrides)
	}
	result, err = loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"API_HOST_OVERRIDES": "autoscaler,other",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.APIHostOverrides) != 2 || result.APIHostOverrides[1] != "other" {
		t.Errorf("set: got %v, want [autoscaler other]", result.APIHostOverrides)
	}
}

// GIT_CLONE_ALLOWED_SCHEMES defaults to http and https and can be replaced.
func TestLoadPortalConfigGitCloneSchemes(t *testing.T) {
	var pc api.PortalConfig
	result, err := loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{})))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(result.GitCloneSchemes, ",") != "http,https" {
		t.Errorf("default: got %v", result.GitCloneSchemes)
	}
	result, err = loadPortalConfig(pc, env.NewVarSet(env.WithMapLookup(map[string]string{
		"GIT_CLONE_ALLOWED_SCHEMES": "https,ssh",
	})))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(result.GitCloneSchemes, ",") != "https,ssh" {
		t.Errorf("set: got %v", result.GitCloneSchemes)
	}
}
