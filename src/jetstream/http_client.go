package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"sync"
	"syscall"
	"time"
)

var (
	// Standard clients
	httpClient        = http.Client{}
	httpClientSkipSSL = http.Client{}
	// Clients to use typically for mutating operations - typically allow a longer request timeout
	httpClientMutating        = http.Client{}
	httpClientMutatingSkipSSL = http.Client{}

	defaultHTTPClientTimeout           int64
	defaultHTTPClientMutatingTimeout   int64
	defaultHTTPClientConnectionTimeout int64

	// Clients for endpoints with a CA certificate, by caClientKey, so their
	// requests share a transport (and its connections) as the standard
	// clients do.
	caClients sync.Map
)

type caClientKey struct {
	caCert   string
	mutating bool
}

func initializeHTTPClients(timeout int64, timeoutMutating int64, connectionTimeout int64) {
	slog.Debug("initializeHTTPClients")

	// Apply sensible defaults when not configured via environment variables
	if timeout <= 0 {
		timeout = 60
	}
	if timeoutMutating <= 0 {
		timeoutMutating = 120
	}
	if connectionTimeout <= 0 {
		connectionTimeout = 10
	}

	// Store default timeouts for when we create a client when a CA Cert is used
	defaultHTTPClientTimeout = timeout
	defaultHTTPClientMutatingTimeout = timeoutMutating
	defaultHTTPClientConnectionTimeout = connectionTimeout
	// Clients built with the previous settings are dropped.
	caClients.Clear()

	tr := createTransport(&tls.Config{InsecureSkipVerify: false})
	httpClient.Transport = tr
	httpClient.CheckRedirect = sameHostRedirectOnly
	httpClient.Timeout = time.Duration(timeout) * time.Second

	trSkipSSL := createTransport(&tls.Config{InsecureSkipVerify: true})
	httpClientSkipSSL.Transport = trSkipSSL
	httpClientSkipSSL.CheckRedirect = sameHostRedirectOnly
	httpClientSkipSSL.Timeout = time.Duration(timeout) * time.Second

	// Clients with longer timeouts (use for mutating operations)
	httpClientMutating.Transport = tr
	httpClientMutating.CheckRedirect = sameHostRedirectOnly
	httpClientMutating.Timeout = time.Duration(timeoutMutating) * time.Second
	httpClientMutatingSkipSSL.Transport = trSkipSSL
	httpClientMutatingSkipSSL.CheckRedirect = sameHostRedirectOnly
	httpClientMutatingSkipSSL.Timeout = time.Duration(timeoutMutating) * time.Second
}

// sameHostRedirectOnly stops a client from following a redirect to a host
// other than the one first requested. Same-host redirects (including a
// switch from http to https) are followed as usual.
func sameHostRedirectOnly(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	if req.URL.Hostname() != via[0].URL.Hostname() {
		return fmt.Errorf("refusing redirect to a different host %q", req.URL.Hostname())
	}
	return nil
}

func createTransport(tlsConfig *tls.Config) *http.Transport {
	// Common KeepAlive dialer shared by transports
	dial := (&net.Dialer{
		Timeout:   time.Duration(defaultHTTPClientConnectionTimeout) * time.Second,
		KeepAlive: 30 * time.Second, // should be less than any proxy connection timeout (typically 2-3 minutes)
	}).DialContext

	tr := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		DialContext:         dial,
		TLSHandshakeTimeout: 10 * time.Second, // 10 seconds is a sound default value (default is 0)
		TLSClientConfig:     tlsConfig,
		MaxIdleConnsPerHost: 20, // Increased from 6 to handle burst parallel API requests
	}

	return tr
}

func (p *portalProxy) GetHttpClient(skipSSLValidation bool, caCert string) http.Client {
	return p.getHttpClient(skipSSLValidation, caCert, false)
}

// guardedDialControl refuses connections to loopback, link-local,
// unspecified and multicast addresses (link-local covers the 169.254.169.254 cloud metadata
// endpoint). It runs after DNS resolution on the concrete IP about to be
// dialed, so a hostname that rebinds to a blocked address is still caught.
func guardedDialControl(network, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return fmt.Errorf("refusing to dial unresolvable address %q", address)
	}
	if isBlockedIP(ip) {
		return fmt.Errorf("refusing to connect to blocked address %s", ip)
	}
	return nil
}

// isBlockedIP reports whether ip is an address the guarded client refuses.
func isBlockedIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsUnspecified() || ip.IsMulticast()
}

// guardedProxyFunc wraps a proxy selection function. When a request would go
// through a proxy, the dial guard only sees the proxy's address, so the
// request's own host is checked here against the same blocked ranges: an IP
// literal directly, a name by resolving it. A name that does not resolve here
// is let through, since a proxy may have DNS that this host does not.
// Requests that bypass the proxy (NO_PROXY) are dialled directly and guarded
// by the dial control.
func guardedProxyFunc(base func(*http.Request) (*url.URL, error)) func(*http.Request) (*url.URL, error) {
	return func(req *http.Request) (*url.URL, error) {
		proxyURL, err := base(req)
		if err != nil || proxyURL == nil {
			return proxyURL, err
		}
		host := req.URL.Hostname()
		ips := []net.IP{}
		if ip := net.ParseIP(host); ip != nil {
			ips = append(ips, ip)
		} else if resolved, lookupErr := net.DefaultResolver.LookupIPAddr(req.Context(), host); lookupErr == nil {
			for _, r := range resolved {
				ips = append(ips, r.IP)
			}
		}
		for _, ip := range ips {
			if isBlockedIP(ip) {
				return nil, fmt.Errorf("refusing to connect to blocked address %s", ip)
			}
		}
		return proxyURL, nil
	}
}

// checkEndpointAddress refuses an endpoint address whose host is, or
// resolves to, a loopback, link-local, unspecified or multicast address.
// A host that does not resolve is left to the endpoint check that follows.
func checkEndpointAddress(apiEndpoint string) error {
	u, err := url.Parse(apiEndpoint)
	if err != nil {
		return err
	}
	host := u.Hostname()
	if ip := net.ParseIP(host); ip != nil {
		if isBlockedIP(ip) {
			return fmt.Errorf("address %s is not allowed", ip)
		}
		return nil
	}
	ips, err := net.LookupIP(host)
	if err != nil {
		return nil
	}
	for _, ip := range ips {
		if isBlockedIP(ip) {
			return fmt.Errorf("address %s is not allowed", ip)
		}
	}
	return nil
}

// GetGuardedHttpClient returns an Http Client that refuses to connect to
// loopback or link-local addresses. Use it wherever the backend fetches a
// URL supplied by the caller (Kube API cert probe, Helm chart download) so
// an operator cannot turn the request into SSRF against internal or cloud
// metadata services. Private (RFC1918) ranges are deliberately allowed —
// Kubernetes API servers legitimately live there.
func (p *portalProxy) GetGuardedHttpClient(skipSSLValidation bool) http.Client {
	dialer := &net.Dialer{
		Timeout:   time.Duration(defaultHTTPClientConnectionTimeout) * time.Second,
		KeepAlive: 30 * time.Second,
		Control:   guardedDialControl,
	}
	tr := &http.Transport{
		Proxy:               guardedProxyFunc(http.ProxyFromEnvironment),
		DialContext:         dialer.DialContext,
		TLSHandshakeTimeout: 10 * time.Second,
		TLSClientConfig:     &tls.Config{InsecureSkipVerify: skipSSLValidation},
		MaxIdleConnsPerHost: 20,
	}
	return http.Client{
		Transport: tr,
		Timeout:   time.Duration(defaultHTTPClientTimeout) * time.Second,
	}
}

// GetHttpClientForRequest returns an Http Client for the giving request
func (p *portalProxy) GetHttpClientForRequest(req *http.Request, skipSSLValidation bool, caCert string) http.Client {
	isMutating := req.Method != "GET" && req.Method != "HEAD"
	return p.getHttpClient(skipSSLValidation, caCert, isMutating)
}

func (p *portalProxy) getHttpClient(skipSSLValidation bool, caCert string, mutating bool) http.Client {
	// We need to create a client with the specified CA Cert
	if len(caCert) > 0 {
		return *getHttpClientWIthCA(caCert, mutating)
	}
	var client http.Client
	if !mutating {
		if skipSSLValidation {
			client = httpClientSkipSSL
		} else {
			client = httpClient
		}
	} else {
		if skipSSLValidation {
			client = httpClientMutatingSkipSSL
		} else {
			client = httpClientMutating
		}
	}
	return client
}

func getHttpClientWIthCA(caCert string, mutating bool) *http.Client {
	key := caClientKey{caCert: caCert, mutating: mutating}
	if client, ok := caClients.Load(key); ok {
		return client.(*http.Client)
	}
	slog.Debug("creating an HTTP client for an endpoint CA certificate", "mutating", mutating)

	rootCAs, err := x509.SystemCertPool()

	if rootCAs == nil || err != nil {
		rootCAs = x509.NewCertPool()
	}

	// Append our cert to the system pool
	if ok := rootCAs.AppendCertsFromPEM([]byte(caCert)); !ok {
		slog.Warn("Could not append the CA - using system certs only")
	}

	config := &tls.Config{
		InsecureSkipVerify: false,
		RootCAs:            rootCAs,
	}

	tr := createTransport(config)
	client := &http.Client{Transport: tr, CheckRedirect: sameHostRedirectOnly}
	if mutating {
		client.Timeout = time.Duration(defaultHTTPClientMutatingTimeout) * time.Second
	} else {
		client.Timeout = time.Duration(defaultHTTPClientTimeout) * time.Second
	}
	stored, _ := caClients.LoadOrStore(key, client)
	return stored.(*http.Client)
}
