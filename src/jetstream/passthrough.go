package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
)

// API Host Prefix to replace if the custom header is supplied
const apiPrefix = "api."

const noTokenHeader = "x-cap-no-token"

type PassthroughErrorStatus struct {
	StatusCode int    `json:"statusCode"`
	Status     string `json:"status"`
}

type PassthroughError struct {
	Error         *PassthroughErrorStatus `json:"error"`
	ErrorResponse *json.RawMessage        `json:"errorResponse"`
}

func getEchoURL(c *echo.Context) url.URL {
	slog.Debug("getEchoURL")
	u := c.Request().URL

	// dereference so we get a copy
	return *u
}

func getEchoHeaders(c *echo.Context) http.Header {
	slog.Debug("getEchoHeaders")
	h := make(http.Header)
	originalHeader := c.Request().Header
	for k, v := range originalHeader {
		if k == "Cookie" {
			continue
		}
		vCopy := make([]string, len(v))
		copy(vCopy, v)
		h[k] = vCopy
	}

	return h
}

func makeRequestURI(c *echo.Context) *url.URL {
	slog.Debug("makeRequestURI")
	uri := getEchoURL(c)
	prefix := strings.TrimSuffix(c.Path(), "*")
	uri.Path = strings.TrimPrefix(uri.Path, prefix)

	return &uri
}

func getPortalUserGUID(c *echo.Context) (string, error) {
	slog.Debug("getPortalUserGUID")
	portalUserGUIDIntf := c.Get("user_id")
	if portalUserGUIDIntf == nil {
		return "", errors.New("corrupted session")
	}
	return portalUserGUIDIntf.(string), nil
}

// getRequestParts reads the request body, refusing more than maxBytes.
func getRequestParts(c *echo.Context, maxBytes int64) (*http.Request, []byte, error) {
	slog.Debug("getRequestParts")
	var body []byte
	var err error
	req := c.Request()
	if bodyReader := req.Body; bodyReader != nil {
		if body, err = io.ReadAll(http.MaxBytesReader(nil, bodyReader, maxBytes)); err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				return nil, nil, echo.NewHTTPError(http.StatusRequestEntityTooLarge, "request body is too large")
			}
			return nil, nil, errors.New("failed to read request body")
		}
	}
	return req, body, nil
}

// requestPartsError keeps the status of a refusal from getRequestParts and
// reports any other failure as a server error.
func requestPartsError(err error) error {
	var he *echo.HTTPError
	if errors.As(err, &he) {
		return err
	}
	return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
}

// dedupeEndpoints drops repeated endpoint ids, keeping the first of each.
func dedupeEndpoints(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, id := range in {
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func buildJSONResponse(cnsiList []string, responses map[string]*api.CNSIRequest) map[string]*json.RawMessage {
	slog.Debug("buildJSONResponse")
	jsonResponse := make(map[string]*json.RawMessage)
	for _, guid := range cnsiList {
		var response []byte
		cnsiResponse, ok := responses[guid]
		var errorStatus = &PassthroughErrorStatus{
			StatusCode: -1,
		}
		var errorResponse []byte
		switch {
		case !ok:
			// No response at all: as ProxyRequest reports an endpoint that
			// did not answer before its timeout.
			errorStatus.StatusCode = http.StatusGatewayTimeout
			errorStatus.Status = "Request timed out"
		case cnsiResponse.Error != nil:
			errorStatus.StatusCode = 500
			errorStatus.Status = cnsiResponse.Error.Error()
		case cnsiResponse.Response != nil:
			response = cnsiResponse.Response
		}
		// Check the HTTP Status code to make sure that it is actually a valid response
		if ok && cnsiResponse.StatusCode >= 400 {
			errorStatus.Status = cnsiResponse.Status
			errorStatus.StatusCode = cnsiResponse.StatusCode
			if errorStatus.StatusCode <= 0 {
				errorStatus.StatusCode = 500
				errorStatus.Status = "Failed to proxy request"
			}
			// Check that the error response was valid json - convert to string otherwise
			if !isValidJSON(cnsiResponse.Response) {
				errorResponse = []byte(fmt.Sprintf("%q", cnsiResponse.Response))
			} else {
				errorResponse = cnsiResponse.Response
			}
		}
		if errorStatus.StatusCode >= 0 {
			passthroughError := &PassthroughError{
				Error:         errorStatus,
				ErrorResponse: (*json.RawMessage)(&errorResponse),
			}
			res, _ := json.Marshal(passthroughError)
			jsonResponse[guid] = (*json.RawMessage)(&res)
		} else {
			if len(response) > 0 {
				jsonResponse[guid] = (*json.RawMessage)(&response)
			} else {
				jsonResponse[guid] = nil
			}
		}
	}

	return jsonResponse
}

// When we move to goland 1.9 we can use json.isValid()
func isValidJSON(data []byte) bool {
	var res interface{}
	err := json.Unmarshal(data, &res)
	return err == nil
}

func (p *portalProxy) buildCNSIRequest(cnsiGUID string, userGUID string, method string, uri *url.URL, body []byte, header http.Header) (api.CNSIRequest, error) {
	slog.Debug("buildCNSIRequest")
	cnsiRequest := api.CNSIRequest{
		GUID:     cnsiGUID,
		UserGUID: userGUID,

		Method: method,
		Body:   body,
		Header: header,
	}

	cnsiRec, err := p.GetCNSIRecord(cnsiGUID)
	if err != nil {
		return cnsiRequest, err
	}

	cnsiRequest.URL = new(url.URL)
	*cnsiRequest.URL = *cnsiRec.APIEndpoint
	// The APIEndpoint might have a path already - so join the request URI to it...
	// but ensure we don't escape parameters again
	extraPath := uri.Path
	if len(uri.RawPath) > 0 {
		extraPath = uri.RawPath
	}
	cnsiRequest.URL.RawPath = path.Join(cnsiRequest.URL.Path, extraPath)
	cnsiRequest.URL.Path, _ = url.PathUnescape(cnsiRequest.URL.RawPath)

	// The joined path must stay at or below the endpoint's own path
	if !pathWithinBase(cnsiRec.APIEndpoint.Path, cnsiRequest.URL.Path) {
		return cnsiRequest, errors.New("the request path is outside the endpoint path")
	}

	cnsiRequest.URL.RawQuery = uri.RawQuery

	return cnsiRequest, nil
}

// pathWithinBase reports whether requestPath, once cleaned, is basePath or
// sits below it.
func pathWithinBase(basePath, requestPath string) bool {
	base := path.Clean("/" + basePath)
	cleaned := path.Clean("/" + requestPath)
	if base == "/" {
		return true
	}
	return cleaned == base || strings.HasPrefix(cleaned, base+"/")
}

// requireVisibleCNSI refuses a GUID that the endpoints list would not show to
// the request's user, answering as if the endpoint did not exist.
func (p *portalProxy) requireVisibleCNSI(c *echo.Context, guid string) error {
	// Without user endpoints every endpoint is a shared one that all users see
	if p.GetConfig().UserEndpointsEnabled == config.UserEndpointsConfigEnum.Disabled {
		return nil
	}
	visible, err := p.buildCNSIList(c)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(visible, func(r *api.CNSIRecord) bool { return r.GUID == guid }) {
		return errors.New("endpoint not found")
	}
	return nil
}

func (p *portalProxy) validateCNSIList(c *echo.Context, cnsiList []string) error {
	_, err := p.loadCNSIList(c, cnsiList)
	return err
}

// loadCNSIList returns the records of the listed endpoints, or an error for
// the first that does not exist or that the request's user cannot see.
func (p *portalProxy) loadCNSIList(c *echo.Context, cnsiList []string) ([]api.CNSIRecord, error) {
	slog.Debug("validateCNSIList")
	records := make([]api.CNSIRecord, 0, len(cnsiList))
	for _, cnsiGUID := range cnsiList {
		rec, err := p.GetCNSIRecord(cnsiGUID)
		if err != nil {
			return nil, err
		}
		if err := p.requireVisibleCNSI(c, cnsiGUID); err != nil {
			return nil, err
		}
		records = append(records, rec)
	}

	return records, nil
}

func fwdCNSIStandardHeaders(cnsiRequest *api.CNSIRequest, req *http.Request) {
	slog.Debug("fwdCNSIStandardHeaders")
	for k, v := range cnsiRequest.Header {
		switch {
		// Skip these
		//  - "Referer" causes CF to fail with a 403
		//  - "Connection", "X-Cap-*" and "Cookie" are consumed by us
		//  - "Accept-Encoding" must be excluded otherwise the transport will expect us to handle the encoding/compression
		//  - X-Forwarded-* headers - these will confuse Cloud Foundry in some cases (e.g. load balancers)
		case k == "Connection", k == "Cookie", k == "Referer", k == "Accept-Encoding",
			strings.HasPrefix(strings.ToLower(k), "x-cap-"),
			strings.HasPrefix(strings.ToLower(k), "x-forwarded-"):

		// Forwarding everything else
		default:
			req.Header[k] = v
		}
	}
}

func (p *portalProxy) proxy(c *echo.Context) error {
	slog.Debug("proxy")
	responses, err := p.ProxyRequest(c, makeRequestURI(c))
	if err != nil {
		return err
	}

	return p.SendProxiedResponse(c, responses)
}

func (p *portalProxy) ProxyRequest(c *echo.Context, uri *url.URL) (map[string]*api.CNSIRequest, error) {
	slog.Debug("ProxyRequest")
	cnsiList := strings.Split(c.Request().Header.Get("x-cap-cnsi-list"), ",")
	shouldPassthrough := c.Request().Header.Get("x-cap-passthrough") == "true"

	cnsiList = dedupeEndpoints(cnsiList)
	if limit := p.GetConfig().MaxProxyEndpoints(); len(cnsiList) > limit {
		return nil, echo.NewHTTPError(http.StatusBadRequest,
			fmt.Sprintf("too many endpoints in one request: %d (max %d)", len(cnsiList), limit))
	}
	cnsiRecords, err := p.loadCNSIList(c, cnsiList)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, err.Error())
	}

	header := getEchoHeaders(c)
	header.Del("Cookie")

	portalUserGUID, err := getPortalUserGUID(c)
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}

	if err := p.refuseSharedMetricsAccess(cnsiRecords, portalUserGUID); err != nil {
		return nil, err
	}

	req, body, err := getRequestParts(c, p.GetConfig().MaxProxyRequestBytes())
	if err != nil {
		return nil, requestPartsError(err)
	}

	if shouldPassthrough {
		if len(cnsiList) > 1 {
			err := errors.New("requested passthrough to multiple CNSIs. Only single CNSI passthroughs are supported")
			return nil, echo.NewHTTPError(http.StatusBadRequest, err.Error())
		}
	}

	// send the request to each CNSI. The channel is buffered to the number of
	// goroutines so that a doRequest can always send its result and exit, even
	// after a timeout path below returns without draining every response.
	done := make(chan *api.CNSIRequest, len(cnsiList))
	for _, cnsi := range cnsiList {
		cnsiRequest, buildErr := p.buildCNSIRequest(cnsi, portalUserGUID, req.Method, uri, body, header)
		if buildErr != nil {
			return nil, echo.NewHTTPError(http.StatusBadRequest, buildErr.Error())
		}
		// Allow the host part of the API URL to be overridden
		apiHost := c.Request().Header.Get("x-cap-api-host")
		// Only the hosts in the API_HOST_OVERRIDES list may be substituted
		if apiHost != "" && slices.Contains(apiHostOverrides(p.GetConfig().APIHostOverrides), apiHost) {
			// Add trailing . for when we replace
			apiHost = apiHost + "."
			// Override the API URL if needed
			if strings.HasPrefix(cnsiRequest.URL.Host, apiPrefix) {
				// Replace 'api.' prefix with supplied prefix
				cnsiRequest.URL.Host = strings.Replace(cnsiRequest.URL.Host, apiPrefix, apiHost, 1)
			} else {
				// Add supplied prefix to the domain
				cnsiRequest.URL.Host = apiHost + cnsiRequest.URL.Host
			}
		}
		go p.doRequest(&cnsiRequest, done)
	}

	// Wait for all responses
	responses := make(map[string]*api.CNSIRequest)

	// Use an overall timeout to prevent blocking forever if a goroutine hangs
	// This prevents 504s from the upstream load balancer/gorouter
	requestTimeout := time.Duration(p.GetConfig().HTTPClientTimeoutInSecs) * time.Second
	if requestTimeout <= 0 {
		requestTimeout = 60 * time.Second
	}
	deadline := time.After(requestTimeout)
	for range cnsiList {
		select {
		case res := <-done:
			responses[res.GUID] = res
		case <-deadline:
			// Return whatever we have so far rather than blocking, and a
			// timeout for each endpoint that has not answered, so the
			// per-endpoint response reports it (buildJSONResponse turns it
			// into the usual {error, errorResponse} entry).
			slog.Warn("Proxy request timed out waiting for all responses", "received", len(responses), "expected", len(cnsiList))
			for _, cnsi := range cnsiList {
				if _, ok := responses[cnsi]; !ok {
					responses[cnsi] = &api.CNSIRequest{
						GUID:       cnsi,
						StatusCode: http.StatusGatewayTimeout,
						Status:     "Request timed out",
						Error:      errors.New("the endpoint did not answer in time"),
					}
				}
			}
			return responses, nil
		}
	}

	return responses, nil
}

// TODO: This should be used by the function above
func (p *portalProxy) DoProxyRequest(requests []api.ProxyRequestInfo) (map[string]*api.CNSIRequest, error) {
	slog.Debug("DoProxyRequest")

	// send the request to each endpoint. Buffered to the number of goroutines so
	// an early return on a build error below cannot leave already-launched
	// doRequest goroutines blocked forever on the send.
	done := make(chan *api.CNSIRequest, len(requests))
	for _, requestInfo := range requests {
		cnsiRequest, buildErr := p.buildCNSIRequest(requestInfo.EndpointGUID, requestInfo.UserGUID, requestInfo.Method, requestInfo.URI, requestInfo.Body, requestInfo.Headers)
		cnsiRequest.ResponseGUID = requestInfo.ResultGUID
		if buildErr != nil {
			return nil, echo.NewHTTPError(http.StatusBadRequest, buildErr.Error())
		}
		go p.doRequest(&cnsiRequest, done)
	}

	responses := make(map[string]*api.CNSIRequest)
	for range requests {
		res := <-done
		responses[res.ResponseGUID] = res
	}

	return responses, nil
}

// Convenience helper for a single request
func (p *portalProxy) DoProxySingleRequest(cnsiGUID, userGUID, method, requestUrl string, headers http.Header, body []byte) (*api.CNSIRequest, error) {
	requests := make([]api.ProxyRequestInfo, 0)

	proxyURL, err := url.Parse(requestUrl)
	if err != nil {
		return nil, err
	}

	req := api.ProxyRequestInfo{}
	req.UserGUID = userGUID
	req.ResultGUID = "REQ_" + cnsiGUID
	req.EndpointGUID = cnsiGUID
	req.Method = method
	req.URI = proxyURL

	if headers != nil {
		req.Headers = headers
	}

	if body != nil {
		req.Body = body
	}

	requests = append(requests, req)

	responses, err := p.DoProxyRequest(requests)
	if err != nil {
		return nil, err
	}

	return responses[req.ResultGUID], err
}

// Convenience helper for a single request using a token
func (p *portalProxy) DoProxySingleRequestWithToken(cnsiGUID string, token *api.TokenRecord, method, requestURL string, headers http.Header, body []byte) (*api.CNSIRequest, error) {
	proxyURL, err := url.Parse(requestURL)
	if err != nil {
		return nil, err
	}

	done := make(chan *api.CNSIRequest)
	cnsiRequest, buildErr := p.buildCNSIRequest(cnsiGUID, "", method, proxyURL, body, headers)
	if buildErr != nil {
		return nil, echo.NewHTTPError(http.StatusBadRequest, buildErr.Error())
	}
	cnsiRequest.Token = token
	go p.doRequest(&cnsiRequest, done)
	res := <-done
	return res, nil
}

func (p *portalProxy) SendProxiedResponse(c *echo.Context, responses map[string]*api.CNSIRequest) error {
	shouldPassthrough := c.Request().Header.Get("x-cap-passthrough") == "true"

	var cnsiList []string
	for k := range responses {
		cnsiList = append(cnsiList, k)
	}

	if shouldPassthrough {
		// A passthrough goes to one endpoint (ProxyRequest refuses more).
		// ProxyRequest reports an endpoint that did not answer in time as a
		// 504 entry; an empty map can still come from another caller.
		if len(cnsiList) == 0 {
			return echo.NewHTTPError(http.StatusGatewayTimeout, "Request timed out")
		}
		res := responses[cnsiList[0]]

		// in passthrough mode, set the status code to that of the single response
		p.setProxiedContentType(c, res)
		c.Response().WriteHeader(res.StatusCode)

		// we don't care if this fails
		_, err := c.Response().Write(res.Response)
		if err != nil {
			slog.Error("failed to write the passthrough response", "error", err)
		}

		return nil
	}

	jsonResponse := buildJSONResponse(cnsiList, responses)
	e := json.NewEncoder(c.Response())
	err := e.Encode(jsonResponse)
	if err != nil {
		slog.Error("failed to encode the JSON response", "error", err)
	}
	return err
}

// metricsEndpointType is the type of a Prometheus metrics endpoint.
const metricsEndpointType = "metrics"

// refuseSharedMetricsAccess stops a user who is not a Stratos administrator
// from sending arbitrary requests to a metrics endpoint through the generic
// proxy on the strength of a shared (or absent) token. The metrics routes
// restrict what such a user may ask for; this route does not. A user with a
// token of their own is not affected.
func (p *portalProxy) refuseSharedMetricsAccess(records []api.CNSIRecord, userGUID string) error {
	for _, rec := range records {
		if rec.CNSIType != metricsEndpointType {
			continue
		}
		if tr, ok := p.GetCNSITokenRecord(rec.GUID, userGUID); ok && !tr.SystemShared {
			continue
		}
		user, err := p.StratosAuthService.GetUser(userGUID)
		if err != nil {
			return echo.NewHTTPError(http.StatusInternalServerError, "Failed to get user information")
		}
		if !user.Admin {
			return echo.NewHTTPError(http.StatusForbidden, "Only administrators can use this endpoint directly")
		}
	}
	return nil
}

// defaultAPIHostOverrides lists the values the x-cap-api-host request header
// may take when API_HOST_OVERRIDES is not set. Each is a host label placed
// in front of the endpoint's domain.
var defaultAPIHostOverrides = []string{"autoscaler"}

func apiHostOverrides(configured []string) []string {
	if len(configured) == 0 {
		return defaultAPIHostOverrides
	}
	return configured
}

func (p *portalProxy) doRequest(cnsiRequest *api.CNSIRequest, done chan<- *api.CNSIRequest) {
	slog.Debug("doRequest", "url", cnsiRequest.URL.String(), "endpoint", cnsiRequest.GUID)
	var body io.Reader
	var res *http.Response
	var req *http.Request
	var err error

	if len(cnsiRequest.Body) > 0 {
		body = bytes.NewReader(cnsiRequest.Body)
	}

	proxyURL := cnsiRequest.URL.String()

	req, err = http.NewRequest(cnsiRequest.Method, proxyURL, body)
	if err != nil {
		cnsiRequest.Error = err
		if done != nil {
			done <- cnsiRequest
		}
		return
	}

	var tokenRec api.TokenRecord
	if cnsiRequest.Token != nil {
		tokenRec = *cnsiRequest.Token
	} else {
		// get a cnsi token record and a cnsi record
		tokenRec, _, err = p.getCNSIRequestRecords(cnsiRequest)
		if err != nil {
			cnsiRequest.Error = err
			if done != nil {
				cnsiRequest.StatusCode = 400
				cnsiRequest.Status = "Unable to retrieve CNSI token record"
				done <- cnsiRequest
			}
			return
		}
	}

	// Copy original headers through, except custom portal-proxy Headers
	fwdCNSIStandardHeaders(cnsiRequest, req)

	// Find the auth provider for the auth type - default ot oauthflow
	authHandler := p.GetAuthProvider(tokenRec.AuthType)
	if authHandler.Handler != nil {
		res, err = authHandler.Handler(cnsiRequest, req)
	} else {
		res, err = p.DoOAuthFlowRequest(cnsiRequest, req)
	}

	if err != nil {
		cnsiRequest.StatusCode = 500
		cnsiRequest.Status = "Error proxying request"
		cnsiRequest.Response = []byte(err.Error())
		cnsiRequest.Error = err
	} else if res.Body != nil {
		cnsiRequest.StatusCode = res.StatusCode
		cnsiRequest.Status = res.Status
		cnsiRequest.ResponseContentType = res.Header.Get("Content-Type")
		defer func() { _ = res.Body.Close() }()
		limit := p.GetConfig().MaxProxyResponseBytes()
		cnsiRequest.Response, cnsiRequest.Error = io.ReadAll(io.LimitReader(res.Body, limit+1))
		if cnsiRequest.Error == nil && int64(len(cnsiRequest.Response)) > limit {
			cnsiRequest.Response = nil
			cnsiRequest.StatusCode = http.StatusBadGateway
			cnsiRequest.Status = "Response too large"
			cnsiRequest.Error = fmt.Errorf("the endpoint's response is larger than the limit of %d bytes", limit)
		}
	}

	// If Status Code >=400, log this as a warning
	if cnsiRequest.StatusCode >= 400 {
		var contentType = "Unknown"
		var contentLength int64 = -1
		if res != nil {
			contentType = res.Header.Get("Content-Type")
			contentLength = res.ContentLength
		}
		slog.Warn("Passthrough response",
			"url", cnsiRequest.URL.String(), "statusCode", cnsiRequest.StatusCode,
			"status", cnsiRequest.Status, "contentType", contentType, "length", contentLength,
			"response", string(cnsiRequest.Response))
	}

	if done != nil {
		done <- cnsiRequest
	}
}

func (p *portalProxy) ProxySingleRequest(c *echo.Context) error {
	slog.Debug("ProxySingleRequest")

	cnsi := c.Param("uuid")

	uri := url.URL{}
	// Ensure we don't escape parameters again
	uri.RawPath = c.Param("*")
	uri.Path, _ = url.PathUnescape(uri.RawPath)

	uri.RawQuery = c.Request().URL.RawQuery

	header := getEchoHeaders(c)
	header.Del("Cookie")
	header.Del(APIKeyHeader)

	portalUserGUID, err := getPortalUserGUID(c)
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, err.Error())
	}

	req, body, err := getRequestParts(c, p.GetConfig().MaxProxyRequestBytes())
	if err != nil {
		return requestPartsError(err)
	}

	if err := p.requireVisibleCNSI(c, cnsi); err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "endpoint not found")
	}

	done := make(chan *api.CNSIRequest)
	cnsiRequest, buildErr := p.buildCNSIRequest(cnsi, portalUserGUID, req.Method, &uri, body, header)
	if buildErr != nil {
		return echo.NewHTTPError(http.StatusBadRequest, buildErr.Error())
	}

	noToken := c.Request().Header.Get(noTokenHeader) == "true"

	if noToken {
		// Fake a token record with no authentication
		cnsiRequest.Token = &api.TokenRecord{
			AuthType: api.AuthConnectTypeNone,
		}
	}

	go p.doRequest(&cnsiRequest, done)
	res := <-done

	// FIXME: cnsiRequest.Status info is lost for failures, only get a status code
	p.setProxiedContentType(c, res)
	c.Response().WriteHeader(res.StatusCode)

	// we don't care if this fails
	_, writeErr := c.Response().Write(res.Response)
	if writeErr != nil {
		slog.Error("failed to write the passthrough response", "error", writeErr)
	}

	return nil
}
