package main

import (
	"bytes"
	"database/sql/driver"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
	mock_api "github.com/cloudfoundry/stratos/src/jetstream/api/mock"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/cloudfoundry/stratos/src/jetstream/testutils"
	"github.com/labstack/echo/v5"
	. "github.com/smartystreets/goconvey/convey"
	"go.uber.org/mock/gomock"
	"gopkg.in/DATA-DOG/go-sqlmock.v1"
)

func TestRegisterCFCluster(t *testing.T) {
	t.Parallel()

	mockV2Info := setupMockEndpointServer(t)

	defer mockV2Info.Close()

	req := setupMockReq("POST", "", map[string]string{
		"cnsi_name":           "Some fancy CF Cluster",
		"api_endpoint":        mockV2Info.URL,
		"skip_ssl_validation": "true",
		"cnsi_client_id":      mockClientId,
		"cnsi_client_secret":  mockClientSecret,
	})

	_, _, ctx, pp, db, mock := setupHTTPTest(req)
	defer db.Close()

	// Set a dummy userid in session - normally the login to UAA would do this.
	sessionValues := make(map[string]interface{})
	sessionValues["user_id"] = mockUserGUID
	sessionValues["exp"] = time.Now().AddDate(0, 0, 1).Unix()

	if errSession := pp.setSessionValues(ctx, sessionValues); errSession != nil {
		t.Error(errors.New("unable to mock/stub user in session object"))
	}

	mock.ExpectExec(insertIntoCNSIs).
		WithArgs(sqlmock.AnyArg(), "Some fancy CF Cluster", "cf", mockV2Info.URL, mockAuthEndpoint, mockTokenEndpoint, mockDopplerEndpoint, true, mockClientId, sqlmock.AnyArg(), false, "", sqlmock.AnyArg(), "", "").
		WillReturnResult(sqlmock.NewResult(1, 1))

	if err := pp.RegisterEndpoint(ctx, getCFPlugin(pp, "cf").Info); err != nil {
		t.Errorf("Failed to register cluster: %v", err)
	}

	if dberr := mock.ExpectationsWereMet(); dberr != nil {
		t.Errorf("There were unfulfilled expectations: %s", dberr)
	}
}

func TestRegisterCFClusterWithMissingName(t *testing.T) {
	t.Parallel()

	mockV2Info := setupMockEndpointServer(t)

	defer mockV2Info.Close()

	req := setupMockReq("POST", "", map[string]string{
		"api_endpoint": mockV2Info.URL,
	})

	_, _, ctx, pp, db, _ := setupHTTPTest(req)

	defer db.Close()

	if err := pp.RegisterEndpoint(ctx, getCFPlugin(pp, "cf").Info); err == nil {
		t.Error("Should not be able to register cluster without cluster name")
	}
}

func getCFPlugin(p *portalProxy, endpointType string) api.EndpointPlugin {

	for _, plugin := range p.Plugins {
		endpointPlugin, err := plugin.GetEndpointPlugin()
		if err != nil {
			// Plugin doesn't implement an Endpoint Plugin interface, skip
			continue
		}

		if endpointType == endpointPlugin.GetType() {
			return endpointPlugin
		}
	}
	return nil
}

func TestRegisterCFClusterWithMissingAPIEndpoint(t *testing.T) {
	t.Parallel()

	mockV2Info := setupMockEndpointServer(t)

	defer mockV2Info.Close()

	req := setupMockReq("POST", "", map[string]string{
		"cnsi_name": "Some fancy CF Cluster",
	})

	_, _, ctx, pp, db, _ := setupHTTPTest(req)

	defer db.Close()

	if err := pp.RegisterEndpoint(ctx, getCFPlugin(pp, "cf").Info); err == nil {
		t.Error("Should not be able to register cluster without api endpoint")
	}
}

func TestRegisterCFClusterWithInvalidAPIEndpoint(t *testing.T) {
	t.Parallel()

	mockV2Info := setupMockEndpointServer(t)

	defer mockV2Info.Close()

	// force a bad api_endpoint to be sure it is handled properly:
	// src: https://bryce.fisher-fleig.org/blog/golang-testing-stdlib-errors/index.html
	req := setupMockReq("POST", "", map[string]string{
		"cnsi_name":    "Some fancy CF Cluster",
		"api_endpoint": "%zzzzz",
	})

	_, _, ctx, pp, db, _ := setupHTTPTest(req)

	defer db.Close()

	if err := pp.RegisterEndpoint(ctx, getCFPlugin(pp, "cf").Info); err == nil {
		t.Error("Should not be able to register cluster without a valid api endpoint")
	}
}

func TestRegisterCFClusterWithBadV2Request(t *testing.T) {
	t.Parallel()

	mockV2Info := setupMockServer(t,
		msRoute("/v2/info"),
		msMethod("GET"),
		msStatus(http.StatusNotFound),
		msBody(""))

	defer mockV2Info.Close()

	req := setupMockReq("POST", "", map[string]string{
		"cnsi_name":    "Some fancy CF Cluster",
		"api_endpoint": mockV2Info.URL,
	})

	_, _, ctx, pp, db, _ := setupHTTPTest(req)

	defer db.Close()

	if err := pp.RegisterEndpoint(ctx, getCFPlugin(pp, "cf").Info); err == nil {
		t.Error("Should not register cluster if call to v2/info fails")
	}
}

func TestRegisterCFClusterButCantSaveCNSIRecord(t *testing.T) {
	t.Parallel()

	mockV2Info := setupMockEndpointServer(t)

	defer mockV2Info.Close()

	req := setupMockReq("POST", "", map[string]string{
		"cnsi_name":    "Some fancy CF Cluster",
		"api_endpoint": mockV2Info.URL,
	})

	_, _, ctx, pp, db, mock := setupHTTPTest(req)

	defer db.Close()

	mock.ExpectExec(insertIntoCNSIs).
		WillReturnError(errors.New("Unknown Database Error"))

	if err := pp.RegisterEndpoint(ctx, getCFPlugin(pp, "cf").Info); err == nil {
		t.Errorf("Unexpected success - should not be able to register cluster without token save.")
	}
}
func TestListCNSIs(t *testing.T) {
	t.Parallel()

	req := setupMockReq("GET", "", nil)

	_, _, ctx, pp, db, mock := setupHTTPTest(req)
	defer db.Close()

	// Mock the CNSIs in the database
	expectedCNSIList := expectCFAndCERows()
	mock.ExpectQuery(selectAnyFromCNSIs).
		WillReturnRows(expectedCNSIList)

	err := pp.listCNSIs(ctx)
	if err != nil {
		t.Errorf("Unable to retriece list of registered CNSIs from /cnsis: %v", err)
	}

	if dberr := mock.ExpectationsWereMet(); dberr != nil {
		t.Errorf("There were unfulfilled expectations: %s", dberr)
	}
}

func TestListCNSIsWhenListFails(t *testing.T) {
	t.Parallel()

	req := setupMockReq("GET", "", nil)

	_, _, ctx, pp, db, mock := setupHTTPTest(req)
	defer db.Close()

	// Mock a database error
	mock.ExpectQuery(selectAnyFromCNSIs).
		WillReturnError(errors.New("Unknown Database Error"))

	err := pp.listCNSIs(ctx)

	if err == nil {
		t.Errorf("Should receive an error when unable to get a list of registered CNSIs from /cnsis: %v", err)
	}
}

func TestGetCFv2InfoWithBadURL(t *testing.T) {
	t.Parallel()

	cfPlugin := initCFPlugin(&portalProxy{})

	endpointPlugin, _ := cfPlugin.GetEndpointPlugin()
	invalidEndpoint := "%zzzz"
	if _, _, err := endpointPlugin.Info(invalidEndpoint, true, ""); err == nil {
		t.Error("getCFv2Info should not return a valid response when the URL is bad.")
	}
}

func TestGetCFv2InfoWithInvalidEndpoint(t *testing.T) {
	t.Parallel()

	cfPlugin := initCFPlugin(&portalProxy{})
	endpointPlugin, _ := cfPlugin.GetEndpointPlugin()

	ep := "http://invalid.net"
	if _, _, err := endpointPlugin.Info(ep, true, ""); err == nil {
		t.Error("getCFv2Info should not return a valid response when the endpoint is invalid.")
	}
}

func TestRegisterEndpointStartsRefreshRoutine(t *testing.T) {
	t.Parallel()

	Convey("Request to register endpoint", t, func() {
		// mock StratosAuthService
		ctrl := gomock.NewController(t)
		mockStratosAuth := mock_api.NewMockStratosAuth(ctrl)
		defer ctrl.Finish()

		// setup mock DB, PortalProxy and mock StratosAuthService
		pp, db, mock := setupPortalProxyWithAuthService(mockStratosAuth)
		defer db.Close()

		pp.Config.AutoRefreshCNSITokens = true

		// mock individual APIEndpoints
		mockV2Info := setupMockEndpointServer(t)
		defer mockV2Info.Close()

		mockUAAResponseModifiedExpiry := mockUAAResponse

		splits := strings.Split(mockUAAResponse.AccessToken, ".")

		decoded, _ := base64.RawStdEncoding.DecodeString(splits[1])

		u := new(api.JWTUserTokenInfo)
		json.Unmarshal(decoded, &u)

		u.TokenExpiry = time.Now().Add(time.Minute * 5).Unix()

		encode, _ := json.Marshal(u)

		splits[1] = base64.RawStdEncoding.EncodeToString(encode)

		mockUAAResponseModifiedExpiry.AccessToken = strings.Join(splits, ".")

		mockUAA := setupMockServer(t,
			msRoute("/oauth/token"),
			msMethod("POST"),
			msStatus(http.StatusOK),
			msBody(jsonMust(mockUAAResponseModifiedExpiry)))

		// mock different users
		mockAdmin := setupMockUser(mockAdminGUID, true, []string{})

		pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

		// setup
		adminEndpoint := setupMockEndpointRegisterRequest(t, mockAdmin.ConnectedUser, mockV2Info, "CF Cluster 1", true, true)

		if errSession := pp.setSessionValues(adminEndpoint.EchoContext, mockAdmin.SessionValues); errSession != nil {
			t.Error(errors.New("unable to mock/stub user in session object"))
		}

		Convey("registering a new endpoint and logging in leads to a refresh routine being started", func() {
			// mock executions
			mockStratosAuth.
				EXPECT().
				GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
				Return(mockAdmin.ConnectedUser, nil)

			// Production no longer SELECTs before INSERT (duplicate-URL check removed in
			// 9a0207f16d — duplicates now allowed for operator multi-auth scenarios).
			mock.
				ExpectExec(insertIntoCNSIs).
				WillReturnResult(sqlmock.NewResult(1, 1))

			fetchInfo := getCFPlugin(pp, "cf").Info
			err := pp.RegisterEndpoint(adminEndpoint.EchoContext, fetchInfo)

			So(err, ShouldBeNil)

			first := adminEndpoint.QueryArgs[:4]
			newRow := append(first, mockUAA.URL)
			last := adminEndpoint.QueryArgs[5:]
			newRow = append(newRow, last...)

			mock.
				ExpectQuery(selectAnyFromCNSIs).
				WillReturnRows(
					sqlmock.NewRows(
						[]string{"guid", "name", "cnsi_type", "api_endpoint", "auth_endpoint", "token_endpoint", "doppler_logging_endpoint", "skip_ssl_validation", "client_id", "client_secret", "sso_allowed", "sub_type", "meta_data", "creator", "ca_cert"},
					).AddRow(newRow...),
				)

			mock.
				ExpectQuery(selectFromCNSIs).
				WillReturnRows(
					sqlmock.NewRows(
						[]string{"guid", "name", "cnsi_type", "api_endpoint", "auth_endpoint", "token_endpoint", "doppler_logging_endpoint", "skip_ssl_validation", "client_id", "client_secret", "sso_allowed", "sub_type", "meta_data", "creator", "ca_cert"},
					).AddRow(newRow...),
				)

			mock.
				ExpectQuery(selectAnyFromTokens).
				WithArgs(newRow[0], mockAdmin.ConnectedUser.GUID).
				WillReturnRows(sqlmock.NewRows([]string{"count(*)"}).AddRow(0))

			mock.
				ExpectExec(insertIntoTokens).
				WillReturnResult(sqlmock.NewResult(1, 1))

			mock.
				ExpectQuery(selectAnyFromCNSIs).
				WillReturnRows(
					sqlmock.NewRows(
						[]string{"guid", "name", "cnsi_type", "api_endpoint", "auth_endpoint", "token_endpoint", "doppler_logging_endpoint", "skip_ssl_validation", "client_id", "client_secret", "sso_allowed", "sub_type", "meta_data", "creator", "ca_cert"},
					).AddRow(newRow...),
				)

			mock.
				ExpectQuery(selectAnyFromCNSIs).
				WillReturnRows(
					sqlmock.NewRows(
						[]string{"guid", "name", "cnsi_type", "api_endpoint", "auth_endpoint", "token_endpoint", "doppler_logging_endpoint", "skip_ssl_validation", "client_id", "client_secret", "sso_allowed", "sub_type", "meta_data", "creator", "ca_cert"},
					).AddRow(newRow...),
				)

			mockStratosAuth.
				EXPECT().
				GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
				Return(mockAdmin.ConnectedUser, nil)

			// value are irrelevant, since we mock the reponse from the uaa regardless but the login won't work without them
			formDataForApiLogin := url.Values{}
			formDataForApiLogin.Set("username", "test")
			formDataForApiLogin.Set("password", "test")
			newReq, _ := http.NewRequest(http.MethodPost, "localhost:9999/some/fake/url", bytes.NewBufferString(formDataForApiLogin.Encode()))
			newReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")

			newContext := adminEndpoint.EchoContext.Echo().NewContext(newReq, adminEndpoint.EchoContext.Response())
			_, err = pp.DoLoginToCNSI(newContext, adminEndpoint.GUID, true)

			// Asynchronosly wait 5 seconds, then cancel the refresh routines
			go func() {
				time.Sleep(time.Second * 5)
				pp.refreshRoutines.cancel()
			}()

			// Wait until all refresh routines have terminated (portalProxy does the same on graceful shutdown)
			pp.refreshRoutines.wg.Wait()

			So(err, ShouldBeNil)
			So(mock.ExpectationsWereMet(), ShouldBeNil)
		})
	})
}

func TestRegisterWithUserEndpointsEnabled(t *testing.T) {
	// execute this in parallel
	t.Parallel()

	Convey("Request to register endpoint", t, func() {

		// mock StratosAuthService
		ctrl := gomock.NewController(t)
		mockStratosAuth := mock_api.NewMockStratosAuth(ctrl)
		defer ctrl.Finish()

		// setup mock DB, PortalProxy and mock StratosAuthService
		pp, db, mock := setupPortalProxyWithAuthService(mockStratosAuth)
		defer db.Close()

		// mock individual APIEndpoints
		mockV2Info := setupMockEndpointServer(t)
		defer mockV2Info.Close()

		// mock different users
		mockAdmin := setupMockUser(mockAdminGUID, true, []string{})
		mockUser1 := setupMockUser(mockUserGUID+"1", false, []string{"stratos.endpointadmin"})
		mockUser2 := setupMockUser(mockUserGUID+"2", false, []string{"stratos.endpointadmin"})

		Convey("with UserEndpointsEnabled=enabled", func() {

			pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

			Convey("as admin", func() {
				Convey("with createSystemEndpoint enabled", func() {
					// setup
					adminEndpoint := setupMockEndpointRegisterRequest(t, mockAdmin.ConnectedUser, mockV2Info, "CF Cluster 1", true, true)

					if errSession := pp.setSessionValues(adminEndpoint.EchoContext, mockAdmin.SessionValues); errSession != nil {
						t.Error(errors.New("unable to mock/stub user in session object"))
					}
					Convey("register new endpoint", func() {
						// mock executions
						mockStratosAuth.
							EXPECT().
							GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
							Return(mockAdmin.ConnectedUser, nil)

						// Production no longer SELECTs for duplicates before INSERT (9a0207f16d).
						mock.ExpectExec(insertIntoCNSIs).
							WithArgs(adminEndpoint.InsertArgs...).
							WillReturnResult(sqlmock.NewResult(1, 1))

						// test
						err := pp.RegisterEndpoint(adminEndpoint.EchoContext, getCFPlugin(pp, "cf").Info)
						dberr := mock.ExpectationsWereMet()

						Convey("there should be no error", func() {
							So(err, ShouldBeNil)
						})

						Convey("there should be no db error", func() {
							So(dberr, ShouldBeNil)
						})
					})
					Convey("create system endpoint over existing user endpoints", func() {
						// setup — userEndpoint simulates a pre-existing user registration with
						// same URL; we no longer mock the SELECT that production used to do,
						// but the fixture remains as documentation of the scenario being tested.
						_ = setupMockEndpointRegisterRequest(t, mockUser1.ConnectedUser, mockV2Info, "CF Cluster 1 User", false, false)

						// mock executions
						mockStratosAuth.
							EXPECT().
							GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
							Return(mockAdmin.ConnectedUser, nil)

						// Production no longer SELECTs for duplicates before INSERT (9a0207f16d).
						// save cnsi
						mock.ExpectExec(insertIntoCNSIs).
							WithArgs(adminEndpoint.InsertArgs...).
							WillReturnResult(sqlmock.NewResult(1, 1))

						// test
						err := pp.RegisterEndpoint(adminEndpoint.EchoContext, getCFPlugin(pp, "cf").Info)
						dberr := mock.ExpectationsWereMet()

						Convey("there should be no error", func() {
							So(err, ShouldBeNil)
						})

						Convey("there should be no db error", func() {
							So(dberr, ShouldBeNil)
						})
					})
					// Removed sub-case "create system endpoint over existing system endpoints":
					// production no longer rejects duplicate URLs (9a0207f16d); duplicates
					// are allowed under the multi-auth operator scenario FWT-929 unblocked.
				})
				Convey("with createSystemEndpoint disabled", func() {

					// setup
					adminEndpoint := setupMockEndpointRegisterRequest(t, mockAdmin.ConnectedUser, mockV2Info, "CF Cluster 1", false, false)
					systemEndpoint := setupMockEndpointRegisterRequest(t, mockAdmin.ConnectedUser, mockV2Info, "CF Cluster 1", false, true)

					if errSession := pp.setSessionValues(adminEndpoint.EchoContext, mockAdmin.SessionValues); errSession != nil {
						t.Error(errors.New("unable to mock/stub user in session object"))
					}

					Convey("register personal endpoint over system endpoint", func() {
						// mock executions
						mockStratosAuth.
							EXPECT().
							GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
							Return(mockAdmin.ConnectedUser, nil)

						// Production no longer SELECTs for duplicates before INSERT (9a0207f16d);
						// systemEndpoint fixture kept above as scenario documentation.
						_ = systemEndpoint

						// save cnsi
						mock.ExpectExec(insertIntoCNSIs).
							WithArgs(adminEndpoint.InsertArgs...).
							WillReturnResult(sqlmock.NewResult(1, 1))

						// test
						err := pp.RegisterEndpoint(adminEndpoint.EchoContext, getCFPlugin(pp, "cf").Info)
						dberr := mock.ExpectationsWereMet()

						Convey("there should be no error", func() {
							So(err, ShouldBeNil)
						})

						Convey("there should be no db error", func() {
							So(dberr, ShouldBeNil)
						})
					})
					// Removed sub-case "register personal endpoint twice": production no longer
					// rejects duplicate registrations (9a0207f16d).
				})
			})

			Convey("as user", func() {
				Convey("with createSystemEndpoint enabled", func() {
					// setup
					userEndpoint := setupMockEndpointRegisterRequest(t, mockUser1.ConnectedUser, mockV2Info, "CF Cluster 1", true, false)

					if errSession := pp.setSessionValues(userEndpoint.EchoContext, mockUser1.SessionValues); errSession != nil {
						t.Error(errors.New("unable to mock/stub user in session object"))
					}

					Convey("register new endpoint", func() {
						// mock executions
						mockStratosAuth.
							EXPECT().
							GetUser(gomock.Eq(mockUser1.ConnectedUser.GUID)).
							Return(mockUser1.ConnectedUser, nil)

						// Production no longer SELECTs for duplicates before INSERT (9a0207f16d).
						mock.ExpectExec(insertIntoCNSIs).
							WithArgs(userEndpoint.InsertArgs...).
							WillReturnResult(sqlmock.NewResult(1, 1))

						err := pp.RegisterEndpoint(userEndpoint.EchoContext, getCFPlugin(pp, "cf").Info)
						dberr := mock.ExpectationsWereMet()

						Convey("there should be no error", func() {
							So(err, ShouldBeNil)
						})

						Convey("there should be no db error", func() {
							So(dberr, ShouldBeNil)
						})
					})
					Convey("register existing endpoint from different user", func() {
						// userEndpoint2 simulates a pre-existing registration by a different
						// user with the same URL; production no longer checks for it.
						_ = setupMockEndpointRegisterRequest(t, mockUser2.ConnectedUser, mockV2Info, "CF Cluster 2", false, false)

						// mock executions
						mockStratosAuth.
							EXPECT().
							GetUser(gomock.Eq(mockUser1.ConnectedUser.GUID)).
							Return(mockUser1.ConnectedUser, nil)

						// Production no longer SELECTs for duplicates before INSERT (9a0207f16d).
						mock.ExpectExec(insertIntoCNSIs).
							WithArgs(userEndpoint.InsertArgs...).
							WillReturnResult(sqlmock.NewResult(1, 1))

						err := pp.RegisterEndpoint(userEndpoint.EchoContext, getCFPlugin(pp, "cf").Info)
						dberr := mock.ExpectationsWereMet()

						Convey("there should be no error", func() {
							So(err, ShouldBeNil)
						})

						Convey("there should be no db error", func() {
							So(dberr, ShouldBeNil)
						})
					})
					// Removed sub-case "register existing endpoint from same user" (user+system
					// enabled): production no longer rejects duplicate registrations
					// (9a0207f16d).
				})
				Convey("with createSystemEndpoint disabled", func() {
					// Removed sub-case "register existing endpoint from same user" (user+system
					// disabled): production no longer rejects duplicate registrations
					// (9a0207f16d). The wrapping Convey is preserved in case future coverage
					// for this config branch is added.
				})

			})
		})
	})
}

func TestListCNSIsWithUserEndpointsEnabled(t *testing.T) {
	t.Parallel()

	Convey("Request to list endpoints", t, func() {

		// mock StratosAuthService
		ctrl := gomock.NewController(t)
		mockStratosAuth := mock_api.NewMockStratosAuth(ctrl)
		defer ctrl.Finish()

		// setup mock DB, PortalProxy and mock StratosAuthService
		pp, db, mock := setupPortalProxyWithAuthService(mockStratosAuth)
		defer db.Close()

		// setup request

		res := httptest.NewRecorder()
		req := setupMockReq("GET", "", nil)
		_, ctx := setupEchoContext(res, req)

		mockAdmin := setupMockUser(mockAdminGUID, true, []string{})
		mockUser1 := setupMockUser(mockUserGUID+"1", false, []string{"stratos.endpointadmin"})
		mockUser2 := setupMockUser(mockUserGUID+"2", false, []string{"stratos.endpointadmin"})

		adminEndpointArgs := createEndpointRowArgs("CF Endpoint 1", "https://127.0.0.1:50001", mockAuthEndpoint, mockTokenEndpoint, mockAdmin.ConnectedUser.GUID, mockAdmin.ConnectedUser.Admin)
		userEndpoint1Args := createEndpointRowArgs("CF Endpoint 2", "https://127.0.0.1:50002", mockAuthEndpoint, mockTokenEndpoint, mockUser1.ConnectedUser.GUID, mockUser1.ConnectedUser.Admin)
		userEndpoint2Args := createEndpointRowArgs("CF Endpoint 3", "https://127.0.0.1:50003", mockAuthEndpoint, mockTokenEndpoint, mockUser2.ConnectedUser.GUID, mockUser2.ConnectedUser.Admin)

		adminRows := testutils.GetEmptyCNSIRows().
			AddRow(adminEndpointArgs...)
		user1Rows := testutils.GetEmptyCNSIRows().
			AddRow(userEndpoint1Args...)
		allRows := testutils.GetEmptyCNSIRows().
			AddRow(adminEndpointArgs...).
			AddRow(userEndpoint1Args...).
			AddRow(userEndpoint2Args...)

		Convey("as admin", func() {

			if errSession := pp.setSessionValues(ctx, mockAdmin.SessionValues); errSession != nil {
				t.Error(errors.New("unable to mock/stub user in session object"))
			}

			Convey("with UserEndpointsEnabled = enabled", func() {
				//expect list all
				pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

				mockStratosAuth.
					EXPECT().
					GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
					Return(mockAdmin.ConnectedUser, nil)

				mock.ExpectQuery(selectFromCNSIs).WillReturnRows(allRows)
				err := pp.listCNSIs(ctx)
				dberr := mock.ExpectationsWereMet()

				Convey("there should be no error", func() {
					So(err, ShouldBeNil)
				})

				Convey("there should be no db error", func() {
					So(dberr, ShouldBeNil)
				})
			})
			Convey("with UserEndpointsEnabled = admin_only", func() {
				//expect list all
				pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.AdminOnly

				mockStratosAuth.
					EXPECT().
					GetUser(gomock.Eq(mockAdmin.ConnectedUser.GUID)).
					Return(mockAdmin.ConnectedUser, nil)

				mock.ExpectQuery(selectFromCNSIs).WillReturnRows(allRows)
				err := pp.listCNSIs(ctx)
				dberr := mock.ExpectationsWereMet()

				Convey("there should be no error", func() {
					So(err, ShouldBeNil)
				})

				Convey("there should be no db error", func() {
					So(dberr, ShouldBeNil)
				})

			})
			Convey("with UserEndpointsEnabled = disabled", func() {
				// expect list creator with ""
				pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Disabled

				mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs("").WillReturnRows(adminRows)
				err := pp.listCNSIs(ctx)
				dberr := mock.ExpectationsWereMet()

				Convey("there should be no error", func() {
					So(err, ShouldBeNil)
				})

				Convey("there should be no db error", func() {
					So(dberr, ShouldBeNil)
				})
			})

		})
		Convey("as user", func() {
			if errSession := pp.setSessionValues(ctx, mockUser1.SessionValues); errSession != nil {
				t.Error(errors.New("unable to mock/stub user in session object"))
			}

			Convey("with UserEndpointsEnabled = enabled", func() {
				// expect list creator with "" and own endpoints
				pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

				mockStratosAuth.
					EXPECT().
					GetUser(gomock.Eq(mockUser1.ConnectedUser.GUID)).
					Return(mockUser1.ConnectedUser, nil)

				mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs(mockUser1.ConnectedUser.GUID).WillReturnRows(user1Rows)
				mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs("").WillReturnRows(adminRows)
				err := pp.listCNSIs(ctx)
				dberr := mock.ExpectationsWereMet()

				Convey("there should be no error", func() {
					So(err, ShouldBeNil)
				})

				Convey("there should be no db error", func() {
					So(dberr, ShouldBeNil)
				})

			})
			Convey("with UserEndpointsEnabled = admin_only", func() {
				// expect list creator with ""
				pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.AdminOnly

				mockStratosAuth.
					EXPECT().
					GetUser(gomock.Eq(mockUser1.ConnectedUser.GUID)).
					Return(mockUser1.ConnectedUser, nil)

				mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs("").WillReturnRows(adminRows)
				err := pp.listCNSIs(ctx)
				dberr := mock.ExpectationsWereMet()

				Convey("there should be no error", func() {
					So(err, ShouldBeNil)
				})

				Convey("there should be no db error", func() {
					So(dberr, ShouldBeNil)
				})

			})
			Convey("with UserEndpointsEnabled = disabled", func() {
				// expect list creator with ""
				pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Disabled

				mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs("").WillReturnRows(adminRows)
				err := pp.listCNSIs(ctx)
				dberr := mock.ExpectationsWereMet()

				Convey("there should be no error", func() {
					So(err, ShouldBeNil)
				})

				Convey("there should be no db error", func() {
					So(dberr, ShouldBeNil)
				})
			})

		})
	})
}

// Endpoints of different types may share a URL: a Metrics endpoint can be
// registered at the Cloud Foundry API's address. With user endpoints on, a
// user's own endpoint hides the system endpoint it duplicates, but only one
// of the same type; two system endpoints never hide each other.
func TestBuildCNSIListHidesOnlyTheSameTypeOfSystemEndpoint(t *testing.T) {
	t.Parallel()

	Convey("Listing endpoints for an endpoint admin with user endpoints on", t, func() {
		ctrl := gomock.NewController(t)
		mockStratosAuth := mock_api.NewMockStratosAuth(ctrl)
		defer ctrl.Finish()

		pp, db, mock := setupPortalProxyWithAuthService(mockStratosAuth)
		defer db.Close()
		pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

		res := httptest.NewRecorder()
		req := setupMockReq("GET", "", nil)
		_, ctx := setupEchoContext(res, req)

		user := setupMockUser(mockUserGUID, false, []string{"stratos.endpointadmin"})
		if errSession := pp.setSessionValues(ctx, user.SessionValues); errSession != nil {
			t.Error(errors.New("unable to mock/stub user in session object"))
		}
		mockStratosAuth.EXPECT().GetUser(gomock.Eq(user.ConnectedUser.GUID)).Return(user.ConnectedUser, nil)

		row := func(name, url, cnsiType, creator string, admin bool) []driver.Value {
			args := createEndpointRowArgs(name, url, mockAuthEndpoint, mockTokenEndpoint, creator, admin)
			args[0] = name
			args[2] = cnsiType
			return args
		}
		ownRows := testutils.GetEmptyCNSIRows().
			AddRow(row("own-metrics", "https://127.0.0.1:50002", "metrics", user.ConnectedUser.GUID, false)...)
		systemRows := testutils.GetEmptyCNSIRows().
			AddRow(row("system-cf", "https://127.0.0.1:50001", "cf", "", true)...).
			AddRow(row("system-metrics-at-cf", "https://127.0.0.1:50001", "metrics", "", true)...).
			AddRow(row("system-metrics", "https://127.0.0.1:50002", "metrics", "", true)...).
			AddRow(row("system-cf-at-own-metrics", "https://127.0.0.1:50002", "cf", "", true)...)

		mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs(user.ConnectedUser.GUID).WillReturnRows(ownRows)
		mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs("").WillReturnRows(systemRows)

		list, err := pp.buildCNSIList(ctx)
		So(err, ShouldBeNil)
		So(mock.ExpectationsWereMet(), ShouldBeNil)

		names := []string{}
		for _, endpoint := range list {
			names = append(names, endpoint.Name)
		}
		So(names, ShouldResemble, []string{"own-metrics", "system-cf", "system-metrics-at-cf", "system-cf-at-own-metrics"})
	})
}

// The list compares addresses the way connect and login do (endpointURLKey):
// host case and a written-out default port do not make a different address;
// another port does.
func TestBuildCNSIListHidesBySameAddressNotSameString(t *testing.T) {
	t.Parallel()

	Convey("Listing endpoints for an endpoint admin with user endpoints on", t, func() {
		ctrl := gomock.NewController(t)
		mockStratosAuth := mock_api.NewMockStratosAuth(ctrl)
		defer ctrl.Finish()

		pp, db, mock := setupPortalProxyWithAuthService(mockStratosAuth)
		defer db.Close()
		pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

		res := httptest.NewRecorder()
		req := setupMockReq("GET", "", nil)
		_, ctx := setupEchoContext(res, req)

		user := setupMockUser(mockUserGUID, false, []string{"stratos.endpointadmin"})
		if errSession := pp.setSessionValues(ctx, user.SessionValues); errSession != nil {
			t.Error(errors.New("unable to mock/stub user in session object"))
		}
		mockStratosAuth.EXPECT().GetUser(gomock.Eq(user.ConnectedUser.GUID)).Return(user.ConnectedUser, nil)

		row := func(name, url, creator string, admin bool) []driver.Value {
			args := createEndpointRowArgs(name, url, mockAuthEndpoint, mockTokenEndpoint, creator, admin)
			args[0] = name
			return args
		}
		ownRows := testutils.GetEmptyCNSIRows().
			AddRow(row("own-cf", "https://API.example.com:443", user.ConnectedUser.GUID, false)...)
		systemRows := testutils.GetEmptyCNSIRows().
			AddRow(row("system-cf", "https://api.example.com", "", true)...).
			AddRow(row("system-cf-other-port", "https://api.example.com:8443", "", true)...)

		mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs(user.ConnectedUser.GUID).WillReturnRows(ownRows)
		mock.ExpectQuery(selectCreatorFromCNSIs).WithArgs("").WillReturnRows(systemRows)

		list, err := pp.buildCNSIList(ctx)
		So(err, ShouldBeNil)
		So(mock.ExpectationsWereMet(), ShouldBeNil)

		names := []string{}
		for _, endpoint := range list {
			names = append(names, endpoint.Name)
		}
		So(names, ShouldResemble, []string{"own-cf", "system-cf-other-port"})
	})
}

// Regression for the migrated endpoint-edit flow: the frontend PUTs the
// endpoint id only in the URL path (POST /pp/v1/endpoints/:id). Before
// UpdateEndpointParams gained the param:"id" tag, Bind left params.ID
// empty and every update failed with the shadow 400 "Missing target
// endpoint" before reaching the endpoint lookup.
func TestUpdateEndpointBindsPathID(t *testing.T) {
	t.Parallel()

	req := setupMockReq("POST", "", map[string]string{"name": "renamed"})
	_, _, ctx, pp, db, _ := setupHTTPTest(req)
	defer db.Close()

	ctx.SetPathValues(echo.PathValues{{Name: "id", Value: mockCNSIGUID}})

	err := pp.updateEndpoint(ctx)
	if err == nil {
		t.Fatal("expected the endpoint lookup to fail (no DB rows mocked)")
	}
	if strings.Contains(err.Error(), "Missing target endpoint") {
		t.Errorf("update rejected before the lookup — path :id was not bound: %v", err)
	}
	// The lookup error names the guid it searched for — proves the path id
	// travelled through Bind into the handler.
	if !strings.Contains(err.Error(), mockCNSIGUID) {
		t.Errorf("expected lookup error to reference the path id %q, got: %v", mockCNSIGUID, err)
	}
}

// A body id may repeat the path id, but must not replace it: the permission
// check for the route ran against the path id.
func TestUpdateEndpointRefusesBodyIDThatDiffersFromPath(t *testing.T) {
	t.Parallel()

	req := setupMockReq("POST", "", map[string]string{"id": "body-id", "name": "renamed"})
	_, _, ctx, pp, db, _ := setupHTTPTest(req)
	defer db.Close()

	ctx.SetPathValues(echo.PathValues{{Name: "id", Value: "path-id"}})

	err := pp.updateEndpoint(ctx)

	var shadow api.ErrHTTPShadow
	if !errors.As(err, &shadow) || shadow.HTTPError.Code != http.StatusBadRequest {
		t.Fatalf("expected a 400 for a differing body id, got %v", err)
	}
}

func TestUpdateEndpointAcceptsBodyIDThatRepeatsPath(t *testing.T) {
	t.Parallel()

	req := setupMockReq("POST", "", map[string]string{"id": mockCNSIGUID, "name": "renamed"})
	_, _, ctx, pp, db, _ := setupHTTPTest(req)
	defer db.Close()

	ctx.SetPathValues(echo.PathValues{{Name: "id", Value: mockCNSIGUID}})

	err := pp.updateEndpoint(ctx)
	if err == nil || !strings.Contains(err.Error(), mockCNSIGUID) {
		t.Errorf("expected the lookup to run for the path id, got %v", err)
	}
}

func TestEndpointClientFallsBackToTheConsoleClient(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name, id, secret, wantID, wantSecret string
	}{
		{"left empty", "", "", "stratos_client", "console-secret"},
		// Copied from another endpoint's review or filled in by the browser:
		// the secret is never shown, so it arrives without one.
		{"console client without its secret", "stratos_client", "", "stratos_client", "console-secret"},
		{"console client with a secret", "stratos_client", "typed", "stratos_client", "typed"},
		{"public client", "cf", "", "cf", ""},
		{"other client", "my-client", "my-secret", "my-client", "my-secret"},
	} {
		id, secret := endpointClient(tc.id, tc.secret, "stratos_client", "console-secret", true)
		if id != tc.wantID || secret != tc.wantSecret {
			t.Errorf("%s: got (%q, %q), want (%q, %q)", tc.name, id, secret, tc.wantID, tc.wantSecret)
		}
	}
}

// A non-admin creator never receives the console's secret.
func TestEndpointClientKeepsTheConsoleSecretFromNonAdmins(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct{ id, secret, consoleSecret string }{
		{"", "", "console-secret"},
		{"stratos_client", "", "console-secret"},
	} {
		_, secret := endpointClient(tc.id, tc.secret, "stratos_client", tc.consoleSecret, false)
		if secret != "" {
			t.Errorf("non-admin got a secret for %q", tc.id)
		}
	}
	// With no console secret there is nothing to protect.
	if id, _ := endpointClient("", "", "stratos_client", "", false); id != "stratos_client" {
		t.Errorf("empty console secret: got client %q", id)
	}
}

// decryptsTo matches an encrypted client secret by its plain text.
type decryptsTo string

func (d decryptsTo) Match(v driver.Value) bool {
	b, ok := v.([]byte)
	if !ok {
		return false
	}
	s, err := crypto.DecryptToken(mockEncryptionKey, b)
	return err == nil && s == string(d)
}

// Edit's "Update Client ID and Client Secret" must fall back like
// registration: the console's Client ID without a secret is the console's
// client, not an ID stored with an empty secret.
func TestUpdateEndpointUsesTheConsoleClientForItsIDWithoutASecret(t *testing.T) {
	t.Parallel()

	req := setupMockReq("POST", "", map[string]string{
		"setClientInfo": "true",
		"clientID":      "stratos_client",
		"clientSecret":  "",
	})
	_, _, ctx, pp, db, mock := setupHTTPTest(req)
	defer db.Close()
	pp.Config.CFClient = "stratos_client"
	pp.Config.CFClientSecret = "console-secret"
	ctx.SetPathValues(echo.PathValues{{Name: "id", Value: mockCFGUID}})

	mock.ExpectQuery(selectAnyFromCNSIs).WillReturnRows(expectCFRow())
	mock.ExpectExec(`UPDATE cnsis`).
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), "stratos_client", decryptsTo("console-secret"), sqlmock.AnyArg(), mockCFGUID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	if err := pp.updateEndpoint(ctx); err != nil {
		t.Fatalf("update failed: %v", err)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("update did not store the console's client: %v", err)
	}
}

// A partial update (an API client sending only the name) must leave the
// stored CA alone; only a ca_cert that is sent changes it, and an empty
// one clears it, which is how the edit form removes a CA.
func TestUpdateEndpointCACert(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name   string
		form   map[string]string
		wantCA string
	}{
		{"name only keeps the CA", map[string]string{"name": "renamed"}, "STORED-CA"},
		{"empty ca_cert clears the CA", map[string]string{"name": "renamed", "ca_cert": ""}, ""},
		{"sent ca_cert replaces the CA", map[string]string{"ca_cert": "NEW-CA"}, "NEW-CA"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := setupMockReq("POST", "", tc.form)
			_, _, ctx, pp, db, mock := setupHTTPTest(req)
			defer db.Close()
			ctx.SetPathValues(echo.PathValues{{Name: "id", Value: mockCFGUID}})

			mock.ExpectQuery(selectAnyFromCNSIs).WillReturnRows(expectCFRowWithCA("STORED-CA"))
			mock.ExpectExec(`UPDATE cnsis`).
				WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), tc.wantCA, mockCFGUID).
				WillReturnResult(sqlmock.NewResult(0, 1))

			if err := pp.updateEndpoint(ctx); err != nil {
				t.Fatalf("update failed: %v", err)
			}
			if err := mock.ExpectationsWereMet(); err != nil {
				t.Errorf("stored CA is not %q after the update: %v", tc.wantCA, err)
			}
		})
	}
}

// Registering a type with no register route (first seen with the
// Autoscaler tile, before the backend had an autoscaler endpoint type)
// returned a plain error, which the user saw as a bare "Internal Server
// Error (500)".
func TestPluginRegisterRouterRefusesUnknownTypesClearly(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct{ endpointType, want string }{
		{"nosuchtype", `"nosuchtype"`},
		{"", "endpoint type"},
	} {
		req := setupMockReq("POST", "", map[string]string{
			"cnsi_name":     "Some endpoint",
			"api_endpoint":  "https://nosuchtype.example.com",
			"endpoint_type": tc.endpointType,
		})
		_, _, ctx, pp, db, _ := setupHTTPTest(req)

		err := pp.pluginRegisterRouter(ctx)
		db.Close()

		// api.NewHTTPError puts the message in the body's "error" field,
		// which is what the register form shows.
		var shadow api.ErrHTTPShadow
		if !errors.As(err, &shadow) {
			t.Fatalf("type %q: want a user-facing HTTP error, got %v", tc.endpointType, err)
		}
		if shadow.HTTPError.Code != http.StatusBadRequest {
			t.Errorf("type %q: want 400, got %d", tc.endpointType, shadow.HTTPError.Code)
		}
		if !strings.Contains(shadow.UserFacingError, tc.want) {
			t.Errorf("type %q: message %q does not name %s", tc.endpointType, shadow.UserFacingError, tc.want)
		}
		// The register form shows this message alone (no "check the
		// address" lead-in) when it sees the reason.
		if !strings.Contains(shadow.HTTPError.Message, `"reason":"unknown_endpoint_type"`) {
			t.Errorf("type %q: body %s lacks the unknown_endpoint_type reason", tc.endpointType, shadow.HTTPError.Message)
		}
	}
}

func TestRefreshableAuthType(t *testing.T) {
	for authType, want := range map[string]bool{
		"": true, api.AuthTypeOAuth2: true,
		api.AuthTypeOIDC: false, "AWS-IAM": false, "GKE": false,
		api.AuthTypeHttpBasic: false,
	} {
		if got := refreshableAuthType(authType); got != want {
			t.Errorf("refreshableAuthType(%q) = %v, want %v", authType, got, want)
		}
	}
}
