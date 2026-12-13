// Package vulnscan shows the findings of vulnerability scanners. A scanner
// is a global endpoint an administrator registers; Stratos finds which
// scanner serves each Cloud Foundry by asking with the viewer's own Cloud
// Foundry token, and calls it with that token. The browser never talks to
// a scanner.
package vulnscan

import (
	"crypto/tls"
	"errors"
	"os"
	"sync"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
)

// Module init will register plugin
func init() {
	api.AddPlugin("vulnscan", []string{"cloudfoundry"}, Init)
}

// Vulnscan is the plugin for vulnerability scanner endpoints.
type Vulnscan struct {
	portalProxy api.PortalProxy
	// clientCert gives the client certificate a scanner asks for during
	// the TLS handshake; nil offers none.
	clientCert func(*tls.CertificateRequestInfo) (*tls.Certificate, error)
	// transports holds one transport per scanner CA certificate (the
	// key; "" for the system CAs only), so calls reuse their connections.
	transports sync.Map
	// links keeps which scanner serves which Cloud Foundry (links.go).
	linksMu sync.Mutex
	links   map[linkKey]link
	// now is the clock for link expiry; nil is time.Now.
	now func() time.Time
}

// Init creates a new Vulnscan
func Init(portalProxy api.PortalProxy) (api.StratosPlugin, error) {
	return &Vulnscan{portalProxy: portalProxy, clientCert: clientCertificate(os.Getenv)}, nil
}

// GetMiddlewarePlugin gets the middleware plugin for this plugin
func (v *Vulnscan) GetMiddlewarePlugin() (api.MiddlewarePlugin, error) {
	return nil, errors.New("Not implemented")
}

// GetEndpointPlugin gets the endpoint plugin for this plugin
func (v *Vulnscan) GetEndpointPlugin() (api.EndpointPlugin, error) {
	return v, nil
}

// GetRoutePlugin gets the route plugin for this plugin
func (v *Vulnscan) GetRoutePlugin() (api.RoutePlugin, error) {
	return v, nil
}

// AddAdminGroupRoutes adds the admin routes for this plugin to the Echo server
func (v *Vulnscan) AddAdminGroupRoutes(echoGroup *echo.Group) {}

// AddSessionGroupRoutes adds the session routes for this plugin to the Echo
// server. The forwarding route takes every method and path under the CF
// GUID, so that a call outside the scanner's API gets the fixed refusal.
func (v *Vulnscan) AddSessionGroupRoutes(echoGroup *echo.Group) {
	echoGroup.GET("/vulnscan/foundations", v.foundations)
	echoGroup.Any("/vulnscan/:cfGuid/*", v.forward)
}

// Init performs plugin initialization
func (v *Vulnscan) Init() error {
	return nil
}
