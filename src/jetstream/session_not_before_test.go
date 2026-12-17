package main

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/sessionstore"
)

type sessionEnding struct {
	t  *testing.T
	e  *echo.Echo
	pp *portalProxy
}

// newSessionEnding serves: POST /login/:user signs in, GET /me answers the
// signed-in user behind the session middleware, POST /end/:user ends the
// user's other sessions.
func newSessionEnding(t *testing.T) *sessionEnding {
	db, err := datastore.GetInMemorySQLLiteConnection()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	store, err := sessionstore.New(db, datastore.SQLITE, "/", 3600, []byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	pp := &portalProxy{SessionStore: store, SessionCookieName: "console-session", DatabaseConnectionPool: db}
	pp.Config.DatabaseProviderName = datastore.SQLITE
	pp.SessionStoreOptions = store.Options
	pp.EmptyCookieMatcher = regexp.MustCompile("console-session=(?:;[ ]*|$)")

	e := echo.New()
	e.POST("/login/:user", func(c *echo.Context) error {
		if err := pp.setLoginSession(c, map[string]interface{}{"user_id": c.Param("user"), "exp": int64(1) << 60}); err != nil {
			return err
		}
		return c.NoContent(http.StatusOK)
	})
	e.GET("/me", func(c *echo.Context) error {
		return c.String(http.StatusOK, c.Get("user_id").(string))
	}, pp.sessionMiddleware())
	e.POST("/end/:user", func(c *echo.Context) error {
		if err := pp.EndOtherSessions(c, c.Param("user")); err != nil {
			return err
		}
		return c.NoContent(http.StatusOK)
	}, pp.sessionMiddleware())
	return &sessionEnding{t: t, e: e, pp: pp}
}

func (s *sessionEnding) send(method, path string, cookie *http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	s.e.ServeHTTP(rec, req)
	return rec
}

func (s *sessionEnding) cookie(rec *httptest.ResponseRecorder) *http.Cookie {
	var last *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == "console-session" {
			last = c
		}
	}
	if last == nil {
		s.t.Fatal("no session cookie set")
	}
	return last
}

// Ending a user's other sessions refuses the sessions signed in before, keeps
// the session that asked, keeps other users' sessions, and lets a new sign-in
// work.
func TestEndOtherSessions(t *testing.T) {
	s := newSessionEnding(t)
	old := s.cookie(s.send(http.MethodPost, "/login/alice", nil))
	mine := s.cookie(s.send(http.MethodPost, "/login/alice", nil))
	bob := s.cookie(s.send(http.MethodPost, "/login/bob", nil))

	for name, c := range map[string]*http.Cookie{"old": old, "mine": mine, "bob": bob} {
		if code := s.send(http.MethodGet, "/me", c).Code; code != http.StatusOK {
			t.Fatalf("before: %s session: %d, want 200", name, code)
		}
	}

	time.Sleep(5 * time.Millisecond)
	rec := s.send(http.MethodPost, "/end/alice", mine)
	if rec.Code != http.StatusOK {
		t.Fatalf("ending sessions: %d", rec.Code)
	}
	mine = s.cookie(rec)

	if code := s.send(http.MethodGet, "/me", old).Code; code == http.StatusOK {
		t.Error("the session from before is still accepted")
	}
	if code := s.send(http.MethodGet, "/me", mine).Code; code != http.StatusOK {
		t.Errorf("the session that asked: %d, want 200", code)
	}
	if code := s.send(http.MethodGet, "/me", bob).Code; code != http.StatusOK {
		t.Errorf("another user's session: %d, want 200", code)
	}
	again := s.cookie(s.send(http.MethodPost, "/login/alice", nil))
	if code := s.send(http.MethodGet, "/me", again).Code; code != http.StatusOK {
		t.Errorf("a new sign-in: %d, want 200", code)
	}
	// Ending twice (the update path) still works.
	time.Sleep(5 * time.Millisecond)
	if rec := s.send(http.MethodPost, "/end/alice", again); rec.Code != http.StatusOK {
		t.Errorf("ending again: %d", rec.Code)
	}
}

// A local-user session older than LOCAL_SESSION_MAX_AGE is refused; with the
// setting unset it is not limited.
func TestLocalSessionMaxAge(t *testing.T) {
	s := newSessionEnding(t)
	s.pp.Config.AuthEndpointType = string(api.Local)
	c := s.cookie(s.send(http.MethodPost, "/login/carol", nil))

	if code := s.send(http.MethodGet, "/me", c).Code; code != http.StatusOK {
		t.Fatalf("no limit set: %d, want 200", code)
	}
	s.pp.Config.LocalSessionMaxAgeInSecs = 3600
	if code := s.send(http.MethodGet, "/me", c).Code; code != http.StatusOK {
		t.Fatalf("inside the limit: %d, want 200", code)
	}
	s.pp.Config.LocalSessionMaxAgeInSecs = 1
	time.Sleep(1100 * time.Millisecond)
	if code := s.send(http.MethodGet, "/me", c).Code; code == http.StatusOK {
		t.Error("a session past the maximum age is still accepted")
	}
}
