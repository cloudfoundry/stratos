package vulnscan

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
)

// EndpointType is the endpoint type of a vulnerability scanner.
const EndpointType = "vulnscan"

// callTimeout bounds a scanner call that is not an export.
const callTimeout = 30 * time.Second

func (v *Vulnscan) GetType() string {
	return EndpointType
}

// Info checks that the URL answers a scanner's health check, with the CA
// given at registration. Calls to a scanner carry a viewer's CF token,
// so the URL must be https and the certificate is always verified: the
// skip flag is ignored. Errors name the scanner's host, never the URL's
// user info or query.
func (v *Vulnscan) Info(apiEndpoint string, _ bool, caCert string) (api.CNSIRecord, interface{}, error) {
	u, err := url.Parse(apiEndpoint)
	if err != nil || u.Host == "" {
		return api.CNSIRecord{}, nil, errors.New("the scanner URL needs a scheme and a host")
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return api.CNSIRecord{}, nil, fmt.Errorf("the scanner at %s must be reached over https", u.Host)
	}
	probe := bareURL(u)
	probe.Path = strings.TrimRight(probe.Path, "/") + "/healthz"
	probe.RawPath = ""

	req, err := http.NewRequest(http.MethodGet, probe.String(), nil)
	if err != nil {
		return api.CNSIRecord{}, nil, fmt.Errorf("the scanner URL at %s is not valid", u.Host)
	}
	res, err := v.client(caCert, callTimeout).Do(req)
	if err != nil {
		return api.CNSIRecord{}, nil, fmt.Errorf("the scanner at %s did not answer its health check: %w",
			u.Host, redactURLError(err, probe.String()))
	}
	drain(res)
	if res.StatusCode != http.StatusOK {
		return api.CNSIRecord{}, nil, fmt.Errorf("the scanner at %s answered its health check with %d",
			u.Host, res.StatusCode)
	}
	return api.CNSIRecord{CNSIType: EndpointType, APIEndpoint: u}, nil, nil
}

// Register registers a scanner as a system endpoint, which every user
// sees. Only an administrator may register one; what a viewer sees
// through it is decided by the scanner from the viewer's own token. A
// scanner is never registered without TLS verification, because every
// call to it carries a viewer's CF token.
func (v *Vulnscan) Register(c *echo.Context) error {
	userID, err := v.portalProxy.GetSessionStringValue(c, "user_id")
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError,
			"Failed to get session user", "Failed to get session user: %v", err)
	}
	user, err := v.portalProxy.GetStratosAuthService().GetUser(userID)
	if err != nil || user == nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError,
			"Failed to get user information", "Failed to get user information: %v", err)
	}
	if !user.Admin {
		return api.NewHTTPError(http.StatusForbidden,
			"Only an administrator can register a vulnerability scanner")
	}

	params := new(api.RegisterEndpointParams)
	if err := api.BindOnce(params, c); err != nil {
		return err
	}
	if skip, _ := strconv.ParseBool(params.SkipSSLValidation); skip {
		return api.NewHTTPError(http.StatusBadRequest,
			"A vulnerability scanner needs a verified TLS connection: register it with its CA certificate instead of skipping TLS validation")
	}
	rec, err := v.portalProxy.DoRegisterEndpoint(params.CNSIName, params.APIEndpoint, false, "", "",
		userID, false, "", true, params.CACert, v.Info)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusCreated, rec)
}

// Connect is refused: a scanner takes the user's Cloud Foundry token.
func (v *Vulnscan) Connect(*echo.Context, api.CNSIRecord, string) (*api.TokenRecord, bool, error) {
	return nil, false, errors.New("Vulnerability scanner endpoints do not take a connection: calls use your Cloud Foundry connection")
}

func (v *Vulnscan) Validate(string, api.CNSIRecord, api.TokenRecord) error {
	return nil
}

func (v *Vulnscan) UpdateMetadata(*api.Info, string, *echo.Context) {}

// client reaches a scanner: it verifies the certificate against the
// system CAs and the scanner's own CA, offers the client certificate
// when the scanner asks for one, and does not follow redirects, so a
// token goes to the registered URL only. A zero timeout leaves the call
// bound by its context alone.
func (v *Vulnscan) client(caCert string, timeout time.Duration) *http.Client {
	return &http.Client{
		Transport: v.transport(caCert),
		Timeout:   timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (v *Vulnscan) transport(caCert string) *http.Transport {
	if tr, ok := v.transports.Load(caCert); ok {
		return tr.(*http.Transport)
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS12}
	if caCert != "" {
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM([]byte(caCert)) {
			slog.Warn("could not read the scanner's CA certificate - using the system CAs only")
		}
		cfg.RootCAs = pool
	}
	if v.clientCert != nil {
		cfg.GetClientCertificate = v.clientCert
	}
	tr := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout: 10 * time.Second,
		TLSClientConfig:     cfg,
		MaxIdleConnsPerHost: 20,
	}
	stored, _ := v.transports.LoadOrStore(caCert, tr)
	return stored.(*http.Transport)
}

// bareURL is u without user info, query or fragment.
func bareURL(u *url.URL) *url.URL {
	b := *u
	b.User = nil
	b.RawQuery = ""
	b.ForceQuery = false
	b.Fragment = ""
	b.RawFragment = ""
	return &b
}

// redactURLError replaces the URL in an HTTP client error with safeURL,
// which carries no query or user info. The error keeps its type, so
// Stratos still tells a certificate problem from other failures.
func redactURLError(err error, safeURL string) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return &url.Error{Op: ue.Op, URL: safeURL, Err: ue.Err}
	}
	return err
}

// drain reads what is left of a response body, so its connection can be
// reused, and closes it.
func drain(res *http.Response) {
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	_ = res.Body.Close()
}
