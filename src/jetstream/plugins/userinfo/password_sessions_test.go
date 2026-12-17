package userinfo

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v5"
	"golang.org/x/crypto/bcrypt"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/localusers"
)

// sessionProxy is the part of the portal proxy the password route uses.
type sessionProxy struct {
	api.PortalProxy
	db    *sql.DB
	cfg   api.PortalConfig
	ended []string
}

func (s *sessionProxy) GetConfig() *api.PortalConfig   { return &s.cfg }
func (s *sessionProxy) GetDatabaseConnection() *sql.DB { return s.db }
func (s *sessionProxy) GetSessionInt64Value(*echo.Context, string) (int64, error) {
	return 1, nil
}
func (s *sessionProxy) GetSessionStringValue(*echo.Context, string) (string, error) {
	return "user-1", nil
}
func (s *sessionProxy) EndOtherSessions(_ *echo.Context, guid string) error {
	s.ended = append(s.ended, guid)
	return nil
}

// A successful password change ends the user's other sessions; a refused one
// does not.
func TestPasswordChangeEndsOtherSessions(t *testing.T) {
	db, err := datastore.GetInMemorySQLLiteConnection()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo, _ := localusers.NewPgsqlLocalUsersRepository(db)
	hash, _ := bcrypt.GenerateFromPassword([]byte("old-pass"), bcrypt.MinCost)
	if err := repo.AddLocalUser(api.LocalUser{UserGUID: "user-1", PasswordHash: hash, Username: "u1", Scope: "stratos.admin"}); err != nil {
		t.Fatal(err)
	}

	sp := &sessionProxy{db: db}
	sp.cfg.AuthEndpointType = "local"
	ui := &UserInfo{portalProxy: sp}
	e := echo.New()
	call := func(body string) int {
		req := httptest.NewRequest(http.MethodPut, "/users/user-1/password", strings.NewReader(body))
		rec := httptest.NewRecorder()
		c := e.NewContext(req, rec)
		c.SetPathValues(echo.PathValues{{Name: "id", Value: "user-1"}})
		if err := ui.updateUserPassword(c); err != nil {
			return http.StatusBadRequest
		}
		return rec.Code
	}

	call(`{"oldPassword":"wrong","password":"new-pass"}`)
	if len(sp.ended) != 0 {
		t.Fatal("a refused password change ended sessions")
	}
	if code := call(`{"oldPassword":"old-pass","password":"new-pass"}`); code != http.StatusOK {
		t.Fatalf("password change: %d", code)
	}
	if len(sp.ended) != 1 || sp.ended[0] != "user-1" {
		t.Fatalf("sessions ended for %v, want [user-1]", sp.ended)
	}
}
