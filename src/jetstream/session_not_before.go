package main

import (
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/datastore"
)

const (
	// sessionIssuedAtKey is the session value that holds when the user signed
	// in, in milliseconds since the epoch.
	sessionIssuedAtKey = "iat"
)

var (
	getSessionNotBeforeSQL    = `SELECT not_before FROM session_not_before WHERE user_guid = $1`
	updateSessionNotBeforeSQL = `UPDATE session_not_before SET not_before = $1 WHERE user_guid = $2`
	insertSessionNotBeforeSQL = `INSERT INTO session_not_before (user_guid, not_before) VALUES ($1, $2)`
)

// errSessionEnded says a session was signed in before its user's sessions
// were ended, or has outlived its maximum age.
var errSessionEnded = errors.New("session has ended")

func (p *portalProxy) sessionSQL(stmt string) string {
	return datastore.ModifySQLStatement(stmt, p.Config.DatabaseProviderName)
}

// sessionNotBefore returns when the user's sessions were last ended, or 0.
func (p *portalProxy) sessionNotBefore(userGUID string) (int64, error) {
	var notBefore int64
	err := p.DatabaseConnectionPool.QueryRow(p.sessionSQL(getSessionNotBeforeSQL), userGUID).Scan(&notBefore)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return notBefore, err
}

// EndOtherSessions records now as the time before which the user's sessions
// no longer count, and marks the session of the request as signed in now so
// the user who asked keeps their session.
func (p *portalProxy) EndOtherSessions(c *echo.Context, userGUID string) error {
	now := time.Now().UnixMilli()

	db := p.DatabaseConnectionPool
	res, err := db.Exec(p.sessionSQL(updateSessionNotBeforeSQL), now, userGUID)
	if err != nil {
		return fmt.Errorf("unable to end the user's other sessions: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		// No row yet (or, on some databases, the value did not change).
		if _, err := db.Exec(p.sessionSQL(insertSessionNotBeforeSQL), userGUID, now); err != nil {
			// Another request may have inserted it first.
			if _, err2 := db.Exec(p.sessionSQL(updateSessionNotBeforeSQL), now, userGUID); err2 != nil {
				return fmt.Errorf("unable to end the user's other sessions: %w", err)
			}
		}
	}

	sessionUser, err := p.GetSessionStringValue(c, "user_id")
	if err == nil && sessionUser == userGUID {
		return p.setSessionValues(c, map[string]interface{}{sessionIssuedAtKey: now})
	}
	return nil
}

// checkSessionStillValid refuses a session that was signed in before the
// user's sessions were ended, and a local-user session older than
// LOCAL_SESSION_MAX_AGE.
func (p *portalProxy) checkSessionStillValid(c *echo.Context) error {
	userID, err := p.GetSessionStringValue(c, "user_id")
	if err != nil {
		return nil // not signed in: nothing to check here
	}
	var issuedAt int64
	if v, err := p.GetSessionValue(c, sessionIssuedAtKey); err == nil {
		issuedAt, _ = v.(int64)
	}

	if maxAge := p.Config.LocalSessionMaxAgeInSecs; maxAge > 0 && api.AuthEndpointTypes[p.Config.AuthEndpointType] == api.Local {
		if issuedAt+int64(maxAge)*1000 < time.Now().UnixMilli() {
			return errSessionEnded
		}
	}

	notBefore, err := p.sessionNotBefore(userID)
	if err != nil {
		slog.Error("unable to check whether the session was ended", "error", err)
		return err
	}
	if issuedAt < notBefore {
		return errSessionEnded
	}
	return nil
}
