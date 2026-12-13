package main

import (
	"net/http"
	"testing"

	"github.com/labstack/echo/v5"
	"go.uber.org/mock/gomock"
	sqlmock "gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	mock_api "github.com/cloudfoundry/stratos/src/jetstream/api/mock"
	"github.com/cloudfoundry/stratos/src/jetstream/testutils"
)

func TestSharedMetricsEndpointNeedsAnAdminOnTheGenericProxy(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name      string
		cnsiType  string
		admin     bool
		wantError bool
	}{
		{"user, metrics endpoint", "metrics", false, true},
		{"admin, metrics endpoint", "metrics", true, false},
		{"user, other endpoint", "cf", false, false},
	} {
		ctrl := gomock.NewController(t)
		mockAuth := mock_api.NewMockStratosAuth(ctrl)
		pp, db, dbMock := setupPortalProxyWithAuthService(mockAuth)

		rec := testutils.GetTestCNSIRecord()
		rec.CNSIType = tc.cnsiType
		if tc.cnsiType == "metrics" {
			// The user has no token of their own: the shared one would be used.
			dbMock.ExpectQuery(selectAnyFromTokens).WillReturnRows(sqlmock.NewRows(nil))
			mockAuth.EXPECT().GetUser(gomock.Any()).Return(&api.ConnectedUser{GUID: mockUserGUID, Admin: tc.admin}, nil)
		}

		err := pp.refuseSharedMetricsAccess([]api.CNSIRecord{*rec}, mockUserGUID)
		var httpErr *echo.HTTPError
		if tc.wantError && (err == nil || !asHTTPStatus(err, &httpErr) || httpErr.Code != http.StatusForbidden) {
			t.Errorf("%s: expected a 403, got %v", tc.name, err)
		}
		if !tc.wantError && err != nil {
			t.Errorf("%s: unexpected error %v", tc.name, err)
		}
		db.Close()
		ctrl.Finish()
	}
}

func asHTTPStatus(err error, target **echo.HTTPError) bool {
	h, ok := err.(*echo.HTTPError)
	*target = h
	return ok
}
