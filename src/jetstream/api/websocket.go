package api

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/coder/websocket"
	"github.com/labstack/echo/v5"
)

const (
	// Send ping messages to peer with this period
	pingPeriod = 27 * time.Second

	// Time allowed for a ping to be written and answered with a pong
	pingWait = 10 * time.Second

	// Bound for writing a single outgoing message
	writeTimeout = 10 * time.Second

	// Consecutive missed pongs tolerated before the peer is considered dead
	maxMissedPongs = 2
)

// ControlMessageLimitEnvVar names the setting for the largest message, in
// bytes, that the terminal and app SSH sockets accept from a browser.
const ControlMessageLimitEnvVar = "CONSOLE_WS_MAX_MESSAGE_BYTES"

// DefaultControlMessageLimit is 1 MiB: those sockets carry key presses,
// pastes and resize events, never file data.
const DefaultControlMessageLimit = 1 << 20

// ControlMessageLimit returns the read limit for a socket that carries small
// interactive messages.
func ControlMessageLimit(v *env.VarSet) int64 {
	return v.Int(ControlMessageLimitEnvVar, DefaultControlMessageLimit)
}

// wsOriginPatterns holds the host patterns (beyond same-origin) that may open a
// WebSocket, derived at startup from ALLOWED_ORIGINS. It is written before any
// request is served, so no lock is needed for the read in websocket.Accept.
var wsOriginPatterns []string

// SetWebSocketAllowedOrigins configures the origin allow-list enforced on
// WebSocket upgrades. Call once during startup with the ALLOWED_ORIGINS config:
// each entry's host becomes an allowed origin pattern. Same-origin requests are
// always allowed, and coder/websocket permits requests with no Origin header
// (non-browser clients such as CLIs), so an empty list enforces same-origin only.
func SetWebSocketAllowedOrigins(origins []string) {
	patterns := make([]string, 0, len(origins))
	for _, o := range origins {
		switch o {
		case "":
			continue
		case "*":
			patterns = append(patterns, "*")
		default:
			if u, err := url.Parse(o); err == nil && u.Host != "" {
				patterns = append(patterns, u.Host)
			} else {
				// Assume the value is already a bare host/pattern.
				patterns = append(patterns, o)
			}
		}
	}
	wsOriginPatterns = patterns
}

// WriteText sends a text message, bounding the write so a wedged peer cannot
// block the caller forever
func WriteText(conn *websocket.Conn, data []byte) error {
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	return conn.Write(ctx, websocket.MessageText, data)
}

// UpgradeToWebSocket upgrades the HTTP connection to a WebSocket and starts a
// keepalive ping loop that closes the connection when the peer stops
// answering, so a handler blocked in Read observes a half-open connection.
// Pongs are only processed while a read is pending, so this variant is for
// handlers that keep a standing read on the connection; use
// UpgradeToWebSocketNoPongCheck otherwise.
func UpgradeToWebSocket(echoContext *echo.Context) (*websocket.Conn, error) {
	return upgradeToWebSocket(echoContext, true)
}

// UpgradeToWebSocketNoPongCheck is UpgradeToWebSocket for handlers that go
// long periods without a pending read (e.g. app deploy during the push
// phase): missed pongs are expected there and only a failure to write the
// ping closes the connection.
func UpgradeToWebSocketNoPongCheck(echoContext *echo.Context) (*websocket.Conn, error) {
	return upgradeToWebSocket(echoContext, false)
}

func upgradeToWebSocket(echoContext *echo.Context, enforcePong bool) (*websocket.Conn, error) {

	slog.Debug("upgrading request to the WebSocket protocol")
	clientWebSocket, err := websocket.Accept(echoContext.Response(), echoContext.Request(), &websocket.AcceptOptions{
		// Reject cross-origin upgrades (Cross-Site WebSocket Hijacking): the
		// default check allows same-origin, and OriginPatterns adds the hosts
		// configured in ALLOWED_ORIGINS. Not setting InsecureSkipVerify keeps
		// the origin check on.
		OriginPatterns:  wsOriginPatterns,
		CompressionMode: websocket.CompressionDisabled,
	})
	if err != nil {
		return nil, fmt.Errorf("Upgrading connection to a WebSocket failed: [%v]", err)
	}
	slog.Debug("upgraded to a WebSocket connection")

	// HSC-1276 - send regular Pings to prevent the WebSocket being closed on
	// us. The request context ends when the handler returns, terminating the
	// loop for finished connections.
	requestContext := echoContext.Request().Context()
	go func() {
		ticker := time.NewTicker(pingPeriod)
		defer ticker.Stop()
		missedPongs := 0
		for {
			select {
			case <-requestContext.Done():
				return
			case <-ticker.C:
			}

			ctx, cancel := context.WithTimeout(requestContext, pingWait)
			err := clientWebSocket.Ping(ctx)
			cancel()

			switch {
			case err == nil:
				missedPongs = 0
			case errors.Is(err, context.DeadlineExceeded):
				// No pong observed - either the peer is gone or no read was
				// pending to process it
				missedPongs++
				if enforcePong && missedPongs > maxMissedPongs {
					slog.Debug("WebSocket peer stopped answering pings, closing the connection",
						"missedPongs", missedPongs)
					_ = clientWebSocket.CloseNow()
					return
				}
			default:
				// The ping could not be written - the connection is dead
				_ = clientWebSocket.CloseNow()
				return
			}
		}
	}()

	return clientWebSocket, nil
}
