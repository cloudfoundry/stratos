package main

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

const (
	// Defaults for LOGIN_RATE_LIMIT_ATTEMPTS and LOGIN_RATE_LIMIT_WINDOW_IN_SECS.
	defaultLoginRateLimitAttempts     = 10
	defaultLoginRateLimitWindowInSecs = 60

	// A client address is forgotten once its window has passed; the table is
	// swept when it grows past this many entries so it cannot grow without bound.
	loginRateLimitSweepSize = 4096
)

// loginRateLimiter counts login attempts per client address in a fixed
// window. It is in-process: each Jetstream instance keeps its own counts.
type loginRateLimiter struct {
	mu       sync.Mutex
	attempts int
	window   time.Duration
	clients  map[string]*loginWindow
}

type loginWindow struct {
	start time.Time
	count int
}

func newLoginRateLimiter(attempts int, window time.Duration) *loginRateLimiter {
	if attempts <= 0 {
		attempts = defaultLoginRateLimitAttempts
	}
	if window <= 0 {
		window = defaultLoginRateLimitWindowInSecs * time.Second
	}
	return &loginRateLimiter{attempts: attempts, window: window, clients: map[string]*loginWindow{}}
}

// allow records an attempt from the client and reports whether it is within the limit.
func (l *loginRateLimiter) allow(client string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	if len(l.clients) > loginRateLimitSweepSize {
		for k, w := range l.clients {
			if now.Sub(w.start) >= l.window {
				delete(l.clients, k)
			}
		}
	}

	w, ok := l.clients[client]
	if !ok || now.Sub(w.start) >= l.window {
		l.clients[client] = &loginWindow{start: now, count: 1}
		return true
	}
	w.count++
	return w.count <= l.attempts
}

// loginGuardMiddleware protects the login route: it refuses a login posted
// from another site, and limits the attempts from one client address.
func (p *portalProxy) loginGuardMiddleware() echo.MiddlewareFunc {
	limiter := newLoginRateLimiter(p.Config.LoginRateLimitAttempts,
		time.Duration(p.Config.LoginRateLimitWindowInSecs)*time.Second)

	return func(h echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			if isCrossSiteRequest(c.Request(), p.Config.AllowedOrigins) {
				return api.NewHTTPShadowError(http.StatusForbidden,
					"Cross-site login requests are not allowed",
					"Refused a cross-site login request")
			}
			if !limiter.allow(c.RealIP(), time.Now()) {
				c.Response().Header().Set("Retry-After",
					strconv.Itoa(int(limiter.window/time.Second)))
				return api.NewHTTPShadowError(http.StatusTooManyRequests,
					"Too many login attempts, try again later",
					"Login rate limit reached")
			}
			return h(c)
		}
	}
}

// isCrossSiteRequest reports whether a browser marked the request as coming
// from another site. Requests that carry neither header (non-browser clients)
// are not cross-site. An Origin that names a different host is refused unless
// the operator listed it in ALLOWED_ORIGINS.
func isCrossSiteRequest(r *http.Request, allowedOrigins []string) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	if origin == "null" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return true
	}
	if strings.EqualFold(u.Host, r.Host) {
		return false
	}
	for _, a := range allowedOrigins {
		if strings.EqualFold(strings.TrimRight(a, "/"), strings.TrimRight(origin, "/")) || a == "*" {
			return false
		}
	}
	return true
}
