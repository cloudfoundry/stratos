package dashboard

import (
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	utilnet "k8s.io/apimachinery/pkg/util/net"
	"k8s.io/client-go/rest"
)

// KubeDashboardProxy proxies a request to the Kube Dash service using the K8S API
func KubeDashboardProxy(c *echo.Context, p api.PortalProxy, config *rest.Config) error {
	cnsiGUID := c.Param("guid")
	prefix := "/pp/v1/apps/kubedash/ui/" + cnsiGUID + "/"
	path := c.Request().RequestURI[len(prefix):]

	slog.Debug("Kubernetes dashboard proxy request", "endpoint", cnsiGUID, "uri", c.Request().RequestURI)

	cnsiRecord, err := p.GetCNSIRecord(cnsiGUID)
	if err != nil {
		return sendErrorPage(c, "Failed to access Kubernetes Dashboard - could not find endpoint")
	}

	session, err := p.GetSession(c)
	if err != nil {
		return sendErrorPage(c, "Failed to access Kubernetes Dashboard - could not get Stratos Session")
	}

	var kubeDashEndpointID string
	var token = ""
	svc := ServiceInfo{}

	sessionData, err := p.GetSessionDataStore().GetValues(session.ID, kubeDashSessionGroup)
	if err != nil {
		return sendErrorPage(c, "Failed to access to Kubernetes Dashboard - could not get Stratos Session data")
	}

	// We have to have cached the data we need via the /login endpoint
	var errors = 0
	var ok bool

	if kubeDashEndpointID, ok = sessionData[kubeDashSessionEndpointID]; !ok {
		errors = errors + 1
	}

	if svc.Namespace, ok = sessionData[kubeDashSessionNamespace]; !ok {
		errors = errors + 1
	}

	if svc.Scheme, ok = sessionData[kubeDashSessionScheme]; !ok {
		errors = errors + 1
	}

	if svc.ServiceName, ok = sessionData[kubeDashSessionServiceName]; !ok {
		errors = errors + 1
	}

	if token, ok = sessionData[kubeDashSessionToken]; !ok {
		errors = errors + 1
	}

	// The cached data must be all there and must be for the correct endpoint
	if errors > 0 || kubeDashEndpointID != cnsiGUID {
		return sendErrorPage(c, "Failed to access to Kubernetes Dashboard - session data invalid")
	}

	apiEndpoint := cnsiRecord.APIEndpoint

	target := fmt.Sprintf("%s/api/v1/namespaces/%s/services/%s:%s:/proxy/%s", apiEndpoint, svc.Namespace, svc.Scheme, svc.ServiceName, path)
	slog.Debug("proxying to the Kubernetes dashboard service", "endpoint", cnsiGUID, "apiEndpoint", apiEndpoint.String(), "target", target)

	targetURL, err := url.Parse(target)
	if err != nil {
		slog.Error("could not parse the Kubernetes dashboard proxy target", "endpoint", cnsiGUID, "target", target, "error", err)
		return sendErrorPage(c, "Failed to access Kubernetes Dashboard - could not build the dashboard service URL")
	}

	req := c.Request()
	w := c.Response()

	loc := targetURL
	loc.RawQuery = req.URL.RawQuery

	// If original request URL ended in '/', append a '/' at the end of the
	// of the proxy URL
	if !strings.HasSuffix(loc.Path, "/") && strings.HasSuffix(req.URL.Path, "/") {
		loc.Path += "/"
	}

	// From pkg/genericapiserver/endpoints/handlers/proxy.go#ServeHTTP:
	// Redirect requests with an empty path to a location that ends with a '/'
	// This is essentially a hack for http://issue.k8s.io/4958.
	// Note: Keep this code after tryUpgrade to not break that flow.
	if len(loc.Path) == 0 {
		slog.Debug("redirecting the Kubernetes dashboard request to a trailing slash", "path", req.URL.Path)
		var queryPart string
		if len(req.URL.RawQuery) > 0 {
			queryPart = "?" + req.URL.RawQuery
		}
		w.Header().Set("Location", req.URL.Path+"/"+queryPart)
		w.WriteHeader(http.StatusMovedPermanently)
		return nil
	}

	transport, err := rest.TransportFor(config)
	if err != nil {
		return err
	}

	// WithContext creates a shallow clone of the request with the new context.
	newReq := req.WithContext(req.Context())
	newReq.Header = utilnet.CloneHeader(req.Header)
	scrubForwardedHeaders(newReq.Header)
	newReq.URL = loc

	proxy := httputil.NewSingleHostReverseProxy(&url.URL{Scheme: loc.Scheme, Host: loc.Host})
	proxy.Transport = transport
	proxy.FlushInterval = defaultFlushInterval
	proxy.ModifyResponse = func(response *http.Response) error {
		slog.Debug("received a Kubernetes dashboard proxy response", "url", loc.String(), "status", response.StatusCode)
		// For the root page, set the session cookie so that the user is automatically logged in from
		// the login we did manually
		setDashboardCookie(response.Header, len(path) == 0, token, strings.TrimSuffix(prefix, "/"))
		return nil
	}

	// Proxy the request
	proxy.ServeHTTP(w, newReq)

	return nil
}

// setDashboardCookie drops every cookie the dashboard service sets, so the
// service cannot plant cookies on the Stratos origin, and on the root page
// sets the jweToken cookie from the login Stratos made. The dashboard's own
// scripts read that cookie, so it cannot be HttpOnly. It is limited to the
// dashboard path, sent only over HTTPS and only from Stratos pages, and
// lasts for the browser session, like the cookie the dashboard writes when
// it refreshes the token.
func setDashboardCookie(h http.Header, root bool, token, path string) {
	h.Del("Set-Cookie")
	if root {
		h.Set("Set-Cookie", fmt.Sprintf("jweToken=%s; Path=%s; Secure; SameSite=Strict", token, path))
	}
}

// scrubForwardedHeaders removes the browser's Stratos credentials before the
// request goes to the dashboard service. Only the dashboard's own jweToken
// cookie is kept.
func scrubForwardedHeaders(h http.Header) {
	h.Del("Authorization")
	h.Del("X-Xsrf-Token")
	for name := range h {
		if strings.HasPrefix(strings.ToLower(name), "x-cap-") {
			h.Del(name)
		}
	}
	var keep []string
	for _, line := range h.Values("Cookie") {
		for _, part := range strings.Split(line, ";") {
			if strings.HasPrefix(strings.TrimSpace(part), "jweToken=") {
				keep = append(keep, strings.TrimSpace(part))
			}
		}
	}
	h.Del("Cookie")
	if len(keep) > 0 {
		h.Set("Cookie", strings.Join(keep, "; "))
	}
}
