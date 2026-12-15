package vulnscan

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
)

// state is how a Cloud Foundry stands with the scanners.
type state string

const (
	// stateServed: a scanner serves the Cloud Foundry.
	stateServed state = "served"
	// stateNotServed: no scanner serves it.
	stateNotServed state = "not_served"
	// stateRefused: a scanner refused the viewer's token.
	stateRefused state = "refused"
	// stateUnreachable: a scanner could not be asked.
	stateUnreachable state = "unreachable"
)

// How long a scanner's answer about a Cloud Foundry is kept. Not served
// is kept briefly, so a CF an operator adds to a scanner's configuration
// shows up within minutes. Served is kept longer: a CF the scanner stops
// serving is noticed sooner anyway, when a forwarded call is answered
// "unknown cf" (forward drops the link then).
const (
	linkServedTTL    = 15 * time.Minute
	linkNotServedTTL = 2 * time.Minute
)

// linkKey is a scanner and the normalized API URL of a Cloud Foundry.
type linkKey struct {
	scanner string
	api     string
}

// link is what a scanner answered about a Cloud Foundry, and the endpoint
// the answer was asked for.
type link struct {
	served  bool
	cfGUID  string
	expires time.Time
}

// normalizeAPI is the form of a Cloud Foundry API URL that links are kept
// under: scheme and host in lower case, no default port, no trailing slash.
// The path is kept.
func normalizeAPI(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return strings.TrimRight(strings.ToLower(raw), "/")
	}
	scheme := strings.ToLower(u.Scheme)
	host, port := strings.ToLower(u.Hostname()), u.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	switch {
	case port != "":
		host = net.JoinHostPort(host, port)
	case strings.Contains(host, ":"):
		host = "[" + host + "]"
	}
	return scheme + "://" + host + strings.TrimRight(u.EscapedPath(), "/")
}

// scannerFor finds the scanner that serves cf, asking each registered
// scanner in GUID order with the viewer's token; the first that serves it
// wins. What a scanner answered, served or not, is kept until an endpoint
// notification names the scanner or the Cloud Foundry. A refusal or a
// failure is not kept: it depends on the viewer or the moment. With no
// scanner serving cf, the state is refused when any scanner refused the
// viewer, else unreachable when any could not be asked, else not served;
// the record is the scanner that gave that state. The state means nothing
// when the error is set; errNotConnected says the viewer holds no token.
func (v *Vulnscan) scannerFor(c *echo.Context, cf api.CNSIRecord, userGUID string) (api.CNSIRecord, state, error) {
	if cf.APIEndpoint == nil {
		return api.CNSIRecord{}, stateNotServed, nil
	}
	endpoints, err := v.portalProxy.ListEndpoints()
	if err != nil {
		return api.CNSIRecord{}, stateUnreachable, fmt.Errorf("listing the scanner endpoints: %w", err)
	}
	var scanners []*api.CNSIRecord
	for _, rec := range endpoints {
		if rec != nil && rec.CNSIType == EndpointType && rec.APIEndpoint != nil {
			scanners = append(scanners, rec)
		}
	}
	slices.SortFunc(scanners, func(a, b *api.CNSIRecord) int { return strings.Compare(a.GUID, b.GUID) })

	apiURL := normalizeAPI(cf.APIEndpoint.String())
	result, resultRec := stateNotServed, api.CNSIRecord{}
	for _, s := range scanners {
		key := linkKey{scanner: s.GUID, api: apiURL}
		if l, ok := v.cachedLink(key); ok {
			if l.served {
				return *s, stateServed, nil
			}
			continue
		}
		st, err := v.probe(c, cf, *s, userGUID)
		if err != nil {
			return api.CNSIRecord{}, stateUnreachable, err
		}
		switch st {
		case stateServed, stateNotServed:
			v.keepLink(key, link{served: st == stateServed, cfGUID: cf.GUID})
			if st == stateServed {
				return *s, stateServed, nil
			}
		default:
			if rank(st) > rank(result) {
				result, resultRec = st, *s
			}
		}
	}
	return resultRec, result, nil
}

// rank orders the states reported when no scanner serves a Cloud Foundry.
func rank(s state) int {
	switch s {
	case stateRefused:
		return 2
	case stateUnreachable:
		return 1
	}
	return 0
}

// probe asks a scanner whether it serves cf: GET /v1/status?cf=<API URL>
// with the viewer's token. The API URL is sent in its canonical spelling
// (normalizeAPI), the one links are kept under and foundations hands to
// the pages, so the spelling proven served is the one the pages send.
func (v *Vulnscan) probe(c *echo.Context, cf, scanner api.CNSIRecord, userGUID string) (state, error) {
	res, err := v.send(c, cf, scanner, userGUID, http.MethodGet,
		"/v1/status?cf="+url.QueryEscape(normalizeAPI(cf.APIEndpoint.String())), nil, "application/json")
	if errors.Is(err, errNotConnected) {
		return "", err
	}
	if err != nil {
		logFailure("could not ask a scanner which Cloud Foundry it serves", err, "scanner", scanner.GUID)
		return stateUnreachable, nil
	}
	defer drain(res)
	switch res.StatusCode {
	case http.StatusOK:
		return stateServed, nil
	case http.StatusUnauthorized, http.StatusForbidden:
		return stateRefused, nil
	case http.StatusBadRequest:
		var answer struct {
			Error string `json:"error"`
		}
		if json.NewDecoder(io.LimitReader(res.Body, 4<<10)).Decode(&answer) == nil && answer.Error == "unknown cf" {
			return stateNotServed, nil
		}
	}
	slog.Warn("a scanner did not say which Cloud Foundry it serves", "scanner", scanner.GUID, "status", res.StatusCode)
	return stateUnreachable, nil
}

func (v *Vulnscan) clock() time.Time {
	if v.now != nil {
		return v.now()
	}
	return time.Now()
}

// cachedLink is the kept answer for key, unless it has expired.
func (v *Vulnscan) cachedLink(key linkKey) (link, bool) {
	v.linksMu.Lock()
	defer v.linksMu.Unlock()
	l, ok := v.links[key]
	if ok && !v.clock().Before(l.expires) {
		delete(v.links, key)
		return link{}, false
	}
	return l, ok
}

// keepLink keeps an answer for linkServedTTL or linkNotServedTTL.
func (v *Vulnscan) keepLink(key linkKey, l link) {
	ttl := linkNotServedTTL
	if l.served {
		ttl = linkServedTTL
	}
	l.expires = v.clock().Add(ttl)
	v.linksMu.Lock()
	defer v.linksMu.Unlock()
	if v.links == nil {
		v.links = map[linkKey]link{}
	}
	v.links[key] = l
}

// dropLink forgets what scanner answered about cf.
func (v *Vulnscan) dropLink(scanner string, cf api.CNSIRecord) {
	if cf.APIEndpoint == nil {
		return
	}
	v.linksMu.Lock()
	defer v.linksMu.Unlock()
	delete(v.links, linkKey{scanner: scanner, api: normalizeAPI(cf.APIEndpoint.String())})
}

// OnEndpointNotification drops the kept links that name the endpoint: a
// scanner by its GUID, a Cloud Foundry by its GUID or API URL.
func (v *Vulnscan) OnEndpointNotification(_ api.EndpointAction, rec *api.CNSIRecord) {
	if rec == nil || (rec.CNSIType != EndpointType && rec.CNSIType != "cf") {
		return
	}
	apiURL := ""
	if rec.CNSIType == "cf" && rec.APIEndpoint != nil {
		apiURL = normalizeAPI(rec.APIEndpoint.String())
	}
	v.linksMu.Lock()
	defer v.linksMu.Unlock()
	for key, l := range v.links {
		if rec.CNSIType == EndpointType {
			if key.scanner == rec.GUID {
				delete(v.links, key)
			}
		} else if l.cfGUID == rec.GUID || (apiURL != "" && key.api == apiURL) {
			delete(v.links, key)
		}
	}
}
