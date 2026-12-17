package main

import (
	"context"
	"database/sql"
	"regexp"
	"sync"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/apikeys"
	"github.com/gorilla/sessions"
	"github.com/labstack/echo/v5"
)

type portalProxy struct {
	Config                 api.PortalConfig
	DatabaseConnectionPool *sql.DB
	SessionStore           api.SessionStorer
	SessionStoreOptions    *sessions.Options
	SessionDataStore       api.SessionDataStore
	Plugins                map[string]api.StratosPlugin
	PluginsStatus          map[string]bool
	Diagnostics            *api.Diagnostics
	SessionCookieName      string
	EmptyCookieMatcher     *regexp.Regexp // Used to detect and remove empty Cookies sent by certain browsers
	AuthProviders          map[string]api.AuthProvider
	env                    *env.VarSet
	// The first-run setup token made at start-up when none is configured.
	setupTokenOnce      sync.Once
	generatedSetupToken string
	refreshRoutines     struct {
		wg      sync.WaitGroup
		context context.Context
		cancel  context.CancelFunc
	}
	// uaaKeys caches the signing keys of the UAAs whose tokens are verified.
	uaaKeys uaaKeyCache
	// endpointAddressCheck decides whether an endpoint address may be
	// registered by a user who is not a Stratos administrator. Nil means
	// checkEndpointAddress.
	endpointAddressCheck func(apiEndpoint string) error
	StratosAuthService   api.StratosAuth
	APIKeysRepository    apikeys.Repository
	PluginRegisterRoutes map[string]func(*echo.Context) error
	StoreFactory         api.StoreFactory
	// indexHTMLTemplate is the pristine index.html, read once at startup;
	// serveIndexHTML injects a per-response CSP nonce into a copy of it. Empty
	// when the UI is not served from disk, which leaves the SPA document on the
	// plain static path with no nonce and no CSP header.
	indexHTMLTemplate string
}

// HttpSessionStore - Interface for a store that can manage HTTP Sessions
type HttpSessionStore interface {
	sessions.Store
	Close()
	StopCleanup(quit chan<- struct{}, done <-chan struct{})
	Cleanup(interval time.Duration) (chan<- struct{}, <-chan struct{})
}
