package vulnscan

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
)

// errNotConnected is send's answer when the viewer holds no token for the
// Cloud Foundry endpoint.
var errNotConnected = errors.New("not connected to the Cloud Foundry")

// send calls a scanner as the viewer: with the viewer's token for the
// Cloud Foundry endpoint cf, and with no other header of the incoming
// request, so the Stratos session cookie and XSRF header never reach a
// scanner. The token is refreshed first when it has expired, and once on
// a 401 with one retry; when a refresh fails, the scanner's 401 is the
// answer. The scanner's certificate is always verified, whatever the
// record's skip flag says, and a scanner URL that is not https is
// refused before the token is read. A request lost on a kept connection
// that the other side was just closing is made again on another one:
// every scanner operation only reads (see allowed). An export has no
// timeout of its own: it ends with the incoming request. The caller
// closes the response body. Errors carry no token and no URL query.
func (v *Vulnscan) send(c *echo.Context, cf, scanner api.CNSIRecord, userGUID, method, pathAndQuery string, body []byte, accept string) (*http.Response, error) {
	if scanner.APIEndpoint == nil {
		return nil, errors.New("the scanner endpoint has no URL")
	}
	if !strings.EqualFold(scanner.APIEndpoint.Scheme, "https") {
		return nil, errors.New("the scanner endpoint's URL is not https, so no token is sent to it")
	}
	token, ok := v.portalProxy.GetCNSITokenRecord(cf.GUID, userGUID)
	if !ok || token.AuthToken == "" {
		return nil, errNotConnected
	}
	refreshFailed := false
	refresh := func() bool {
		t, err := v.portalProxy.RefreshOAuthToken(cf.SkipSSLValidation, cf.GUID, userGUID,
			cf.ClientId, cf.ClientSecret, cf.TokenEndpoint)
		if err != nil {
			// The refresh error is not logged: it may echo the token
			// endpoint's answer.
			slog.Debug("could not refresh the Cloud Foundry token for a scanner call", "endpoint", cf.GUID)
			refreshFailed = true
			return false
		}
		token = t
		return true
	}
	if token.TokenExpiry > 0 && time.Unix(token.TokenExpiry, 0).Before(time.Now()) {
		refresh()
	}

	base := strings.TrimRight(bareURL(scanner.APIEndpoint).String(), "/")
	path, _, _ := strings.Cut(pathAndQuery, "?")
	safeURL := base + path
	timeout := callTimeout
	if path == "/v1/exports" {
		timeout = 0
	}
	client := v.client(scanner.CACert, timeout)

	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(c.Request().Context(), method, base+pathAndQuery, bytes.NewReader(body))
		if err != nil {
			return nil, errors.New("the scanner request is not valid")
		}
		req.Header.Set("Authorization", "bearer "+token.AuthToken)
		// An entry without a value tells http.Transport that a POST is
		// safe to repeat, as a GET is. It is not sent.
		req.Header["Idempotency-Key"] = []string{}
		if len(body) > 0 {
			req.Header.Set("Content-Type", "application/json")
		}
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, redactURLError(err, safeURL)
		}
		if res.StatusCode != http.StatusUnauthorized || attempt > 0 || refreshFailed || !refresh() {
			return res, nil
		}
		drain(res)
	}
}

// logFailure says why a scanner call came to nothing, as a warning, so an
// operator sees what is behind "could not be reached". A call that ended
// because the browser gave its request up says nothing about the scanner:
// that is for debugging only.
func logFailure(msg string, err error, attrs ...any) {
	level := slog.LevelWarn
	if errors.Is(err, context.Canceled) {
		level = slog.LevelDebug
	}
	slog.Log(context.Background(), level, msg, append(attrs, "error", err)...)
}
