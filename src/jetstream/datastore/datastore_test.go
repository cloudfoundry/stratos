package datastore

import (
	"errors"
	"fmt"

	// "net/url"
	"testing"
	// "time"

	"gopkg.in/DATA-DOG/go-sqlmock.v1"

	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	. "github.com/smartystreets/goconvey/convey"
)

func TestDatastore(t *testing.T) {

	var (
		mockDatabaseProvider   = "pgsql"
		mockUsername           = "user1"
		mockPassword           = "foobar"
		mockDatabase           = "mydb"
		mockHost               = "localhost"
		mockPort               = 5432
		mockSSLModeDisable     = "disable"
		mockSSLModeRequire     = "require"
		mockSSLModeVerifyCA    = "verify-ca"
		mockConnTimeout        = 5
		mockSSLCertificate     = "ssl-certificate-related-stuff"
		mockSSLKey             = "ssl-key-related-stuff"
		mockSSLRootCertificate = "ssl-root-certificate-related-stuff"
	)

	Convey("Given the requirement for a non-TLS database connection", t, func() {

		var mockDatabaseConfigNoSSL = DatabaseConfig{
			DatabaseProvider:        mockDatabaseProvider,
			Username:                mockUsername,
			Password:                mockPassword,
			Database:                mockDatabase,
			Host:                    mockHost,
			Port:                    mockPort,
			SSLMode:                 mockSSLModeDisable,
			ConnectionTimeoutInSecs: mockConnTimeout,
		}

		db, _, err := sqlmock.New()
		if err != nil {
			t.Errorf("an error '%s' was not expected when opening a stub database connection", err)
		}
		defer func() { _ = db.Close() }()

		Convey("when the database config is valid", func() {

			Convey("err will be nil", func() {
				_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
				So(err, ShouldBeNil)
			})

			Convey("a valid non-TLS DatabaseConfig will be returned", func() {
				dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
				So(dc, ShouldResemble, mockDatabaseConfigNoSSL)
			})

			Convey("database config can be used to build a connection string", func() {
				expectedConnString := `user='user1' password='foobar' dbname='mydb' host='localhost' port=5432 connect_timeout=5 sslmode='disable'`

				dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
				connStr := buildConnectionString(dc)
				So(connStr, ShouldEqual, expectedConnString)
			})

			Convey("connection string will not contain anything SSL related", func() {
				dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
				connStr := buildConnectionString(dc)
				So(connStr, ShouldNotContainSubstring, "sslcert")
				So(connStr, ShouldNotContainSubstring, "sslkey")
				So(connStr, ShouldNotContainSubstring, "sslrootcert")
			})

			Convey("when the connection timeout is less than zero", func() {

				expectedDefaultTimeout := 10
				mockDatabaseConfigNoSSL.ConnectionTimeoutInSecs = -1

				Convey("the default connection timeout will be set", func() {
					dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(dc.ConnectionTimeoutInSecs, ShouldEqual, expectedDefaultTimeout)
				})

				Convey("no error will be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldBeNil)
				})

				Convey("database config can be used to build a connection string", func() {
					expectedConnString := `user='user1' password='foobar' dbname='mydb' host='localhost' port=5432 connect_timeout=10 sslmode='disable'`

					dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					connStr := buildConnectionString(dc)
					So(connStr, ShouldEqual, expectedConnString)
				})

			})

			Convey("when the connection timeout is zero", func() {

				expectedDefaultTimeout := 10
				mockDatabaseConfigNoSSL.ConnectionTimeoutInSecs = 0

				Convey("the default connection timeout will be set", func() {
					dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(dc.ConnectionTimeoutInSecs, ShouldEqual, expectedDefaultTimeout)
				})

				Convey("no error will be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldBeNil)
				})
			})
		})

		Convey("when the database config is invalid", func() {

			Convey("when username is missing", func() {

				mockDatabaseConfigNoSSL.Username = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: username"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when password is missing", func() {

				mockDatabaseConfigNoSSL.Password = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: password"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when database is missing", func() {

				mockDatabaseConfigNoSSL.Database = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: database name"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when host is missing", func() {

				mockDatabaseConfigNoSSL.Host = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: host/hostname"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when port is 0", func() {

				mockDatabaseConfigNoSSL.Port = 0
				expectedErrorMessage := "parameter validation failed: Parameter's length was not greater than:  port(0) < 0"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when port is < 0", func() {

				mockDatabaseConfigNoSSL.Port = -1
				expectedErrorMessage := "parameter validation failed: Parameter's length was not greater than:  port(-1) < 0"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when port is > 65535", func() {

				mockDatabaseConfigNoSSL.Port = 65536
				expectedErrorMessage := "parameter validation failed: Not()"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when connection timeout is zero", func() {

				mockDatabaseConfigNoSSL.Port = 65536
				expectedErrorMessage := "parameter validation failed: Not()"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when missing ssl mode", func() {

				mockDatabaseConfigNoSSL.SSLMode = ""
				expectedErrorMessage := fmt.Sprintf("invalid SSL mode: %s", mockDatabaseConfigNoSSL.SSLMode)

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when ssl mode is false, as for MySQL", func() {

				mockDatabaseConfigNoSSL.SSLMode = "false"

				Convey("it is read as disable", func() {
					dc, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldBeNil)
					So(dc.SSLMode, ShouldEqual, mockSSLModeDisable)
				})
			})

			Convey("when invalid ssl mode", func() {

				mockDatabaseConfigNoSSL.SSLMode = "ekhewjhfjk"
				expectedErrorMessage := fmt.Sprintf("invalid SSL mode: %s", mockDatabaseConfigNoSSL.SSLMode)

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigNoSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})
		})
	})

	Convey("Given the requirement for a TLS database connection", t, func() {

		var mockDatabaseConfigSSL = DatabaseConfig{
			DatabaseProvider:        mockDatabaseProvider,
			Username:                mockUsername,
			Password:                mockPassword,
			Database:                mockDatabase,
			Host:                    mockHost,
			Port:                    mockPort,
			SSLMode:                 mockSSLModeRequire,
			ConnectionTimeoutInSecs: mockConnTimeout,
			SSLCertificate:          mockSSLCertificate,
			SSLKey:                  mockSSLKey,
			SSLRootCertificate:      mockSSLRootCertificate,
		}

		db, _, err := sqlmock.New()
		if err != nil {
			t.Errorf("an error '%s' was not expected when opening a stub database connection", err)
		}
		defer func() { _ = db.Close() }()

		Convey("when the database config is valid", func() {

			Convey("err will be nil", func() {
				_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
				So(err, ShouldBeNil)
			})

			Convey("a valid non-TLS DatabaseConfig will be returned", func() {
				connStr, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
				So(connStr, ShouldResemble, mockDatabaseConfigSSL)
			})

			Convey("database config can be used to build a connection string", func() {
				expectedConnString := `user='user1' password='foobar' dbname='mydb' host='localhost' port=5432 connect_timeout=5 sslmode='require' sslcert='ssl-certificate-related-stuff' sslkey='ssl-key-related-stuff' sslrootcert='ssl-root-certificate-related-stuff'`

				dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
				connStr := buildConnectionString(dc)
				So(connStr, ShouldEqual, expectedConnString)
			})

			Convey("when the connection timeout is less than zero", func() {

				expectedDefaultTimeout := 10
				mockDatabaseConfigSSL.ConnectionTimeoutInSecs = -1

				Convey("the default connection timeout will be set", func() {
					dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(dc.ConnectionTimeoutInSecs, ShouldEqual, expectedDefaultTimeout)
				})

				Convey("no error will be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldBeNil)
				})
			})

			Convey("when the connection timeout is zero", func() {

				expectedDefaultTimeout := 10
				mockDatabaseConfigSSL.ConnectionTimeoutInSecs = 0

				Convey("the default connection timeout will be set", func() {
					dc, _ := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(dc.ConnectionTimeoutInSecs, ShouldEqual, expectedDefaultTimeout)
				})

				Convey("no error will be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldBeNil)
				})
			})

		})

		Convey("when the database config is invalid", func() {

			Convey("when username is missing", func() {

				mockDatabaseConfigSSL.Username = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: username"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when password is missing", func() {

				mockDatabaseConfigSSL.Password = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: password"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when database is missing", func() {

				mockDatabaseConfigSSL.Database = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: database name"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when host is missing", func() {

				mockDatabaseConfigSSL.Host = ""
				expectedErrorMessage := "parameter validation failed: Parameter was nil: host/hostname"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when port is 0", func() {

				mockDatabaseConfigSSL.Port = 0
				expectedErrorMessage := "parameter validation failed: Parameter's length was not greater than:  port(0) < 0"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when port is < 0", func() {

				mockDatabaseConfigSSL.Port = -1
				expectedErrorMessage := "parameter validation failed: Parameter's length was not greater than:  port(-1) < 0"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when port is > 65535", func() {

				mockDatabaseConfigSSL.Port = 65536
				expectedErrorMessage := "parameter validation failed: Not()"

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when missing ssl mode", func() {

				mockDatabaseConfigSSL.SSLMode = ""
				expectedErrorMessage := fmt.Sprintf("invalid SSL mode: %s", mockDatabaseConfigSSL.SSLMode)

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})

			Convey("when invalid ssl mode", func() {

				mockDatabaseConfigSSL.SSLMode = "jhfewhjfejwhgfj"
				expectedErrorMessage := fmt.Sprintf("invalid SSL mode: %s", mockDatabaseConfigSSL.SSLMode)

				Convey("an error should be returned", func() {
					_, err := NewDatabaseConnectionParametersFromConfig(mockDatabaseConfigSSL)
					So(err, ShouldResemble, errors.New(expectedErrorMessage))
				})
			})
		})
	})

	Convey("Given the requirement for the connection to be TLS secured", t, func() {
		var mockDatabaseConfigSSL = DatabaseConfig{
			DatabaseProvider:        mockDatabaseProvider,
			Username:                mockUsername,
			Password:                mockPassword,
			Database:                mockDatabase,
			Host:                    mockHost,
			Port:                    mockPort,
			SSLMode:                 mockSSLModeRequire,
			ConnectionTimeoutInSecs: mockConnTimeout,
			SSLRootCertificate:      mockSSLRootCertificate,
		}

		mockEnvVarsMap := make(map[string]string)
		mockEnvVarsMap["DB_SSL_MODE"] = mockSSLModeVerifyCA
		mockEnvVarsMap["VCAP_SERVICES"] = `{"cf-postgresql-service": [ { "name": "mock-stratos-ssl", "credentials": { "cacrt": "mockcert", "host": "mockhost", "name": "mockname", "password": "mockpassword", "port": 5432, "username": "mockusername", "uri": "postgres://mockusername:mockpassword@mockhost:5432/mockname?mockquery=true" } } ] }`

		mockVarSet := env.NewVarSet(env.WithMapLookup(mockEnvVarsMap))

		db, _, err := sqlmock.New()
		if err != nil {
			t.Errorf("an error '%s' was not expected when opening a stub database connection", err)
		}
		defer func() { _ = db.Close() }()

		Convey("when the cloudfoundry database config is present", func() {

			Convey("err will be nil", func() {
				_, err := ParseCFEnvs(&mockDatabaseConfigSSL, mockVarSet)
				So(err, ShouldBeNil)
				So(mockDatabaseConfigSSL.SSLRootCertificate, ShouldContainSubstring, "postgres-ssl-")
				So(mockDatabaseConfigSSL.SSLRootCertificate, ShouldEndWith, ".crt")
				So(mockDatabaseConfigSSL.Username, ShouldEqual, "mockusername")
				So(mockDatabaseConfigSSL.Password, ShouldEqual, "mockpassword")
				So(mockDatabaseConfigSSL.Database, ShouldEqual, "mockname")
				So(mockDatabaseConfigSSL.Host, ShouldEqual, "mockhost")
				So(mockDatabaseConfigSSL.SSLMode, ShouldEqual, mockSSLModeVerifyCA)
			})
		})

		Convey("when the cloudfoundry database config is present but incomplete", func() {

			Convey("err will be nil and fallback to uri will be used", func() {
				Convey("with query params present", func() {
					mockEnvVarsMap["VCAP_SERVICES"] = `{"cf-postgresql-service": [ { "name": "mock-stratos-ssl", "credentials": { "cacrt": "mockcert", "host": "mockhost", "password": "mockpassword", "port": 5432, "username": "mockusername", "uri": "postgres://mockusername:mockpassword@mockhost:5432/mockname?mockquery=true" } } ] }`
					mockVarSet := env.NewVarSet(env.WithMapLookup(mockEnvVarsMap))

					_, err := ParseCFEnvs(&mockDatabaseConfigSSL, mockVarSet)
					So(err, ShouldBeNil)
					So(mockDatabaseConfigSSL.SSLRootCertificate, ShouldContainSubstring, "postgres-ssl-")
					So(mockDatabaseConfigSSL.SSLRootCertificate, ShouldEndWith, ".crt")
					So(mockDatabaseConfigSSL.Username, ShouldEqual, "mockusername")
					So(mockDatabaseConfigSSL.Password, ShouldEqual, "mockpassword")
					So(mockDatabaseConfigSSL.Database, ShouldEqual, "mockname")
					So(mockDatabaseConfigSSL.Host, ShouldEqual, "mockhost")
					So(mockDatabaseConfigSSL.SSLMode, ShouldEqual, mockSSLModeVerifyCA)
					So(mockDatabaseConfigSSL.QueryParams, ShouldEqual, map[string]string{"mockquery": "true"})
				})

				Convey("without query params present", func() {
					mockEnvVarsMap["VCAP_SERVICES"] = `{"cf-postgresql-service": [ { "name": "mock-stratos-ssl", "credentials": { "cacrt": "mockcert", "host": "mockhost", "password": "mockpassword", "port": 5432, "username": "mockusername", "uri": "postgres://mockusername:mockpassword@mockhost:5432/mockname" } } ] }`
					mockVarSet := env.NewVarSet(env.WithMapLookup(mockEnvVarsMap))

					_, err := ParseCFEnvs(&mockDatabaseConfigSSL, mockVarSet)
					So(err, ShouldBeNil)
					So(mockDatabaseConfigSSL.SSLRootCertificate, ShouldContainSubstring, "postgres-ssl-")
					So(mockDatabaseConfigSSL.SSLRootCertificate, ShouldEndWith, ".crt")
					So(mockDatabaseConfigSSL.Username, ShouldEqual, "mockusername")
					So(mockDatabaseConfigSSL.Password, ShouldEqual, "mockpassword")
					So(mockDatabaseConfigSSL.Database, ShouldEqual, "mockname")
					So(mockDatabaseConfigSSL.Host, ShouldEqual, "mockhost")
					So(mockDatabaseConfigSSL.SSLMode, ShouldEqual, mockSSLModeVerifyCA)
					So(mockDatabaseConfigSSL.QueryParams, ShouldEqual, map[string]string{})
				})
			})
		})
	})
}

func TestCFDatabaseSSLModeFollowsServiceURI(t *testing.T) {
	cases := []struct {
		name, uri, tag, setting, want string
	}{
		{"postgres require", "postgres://u:p@h:5432/d?sslmode=require", "", "", "require"},
		{"postgres verify-full", "postgres://u:p@h:5432/d?x=1&sslmode=verify-full", "", "", "verify-full"},
		{"postgres none", "postgres://u:p@h:5432/d", "", "", "disable"},
		{"postgres unknown value", "postgres://u:p@h:5432/d?sslmode=prefer", "", "", "disable"},
		{"setting wins", "postgres://u:p@h:5432/d?sslmode=require", "", "verify-ca", "verify-ca"},
		{"setting can disable", "postgres://u:p@h:5432/d?sslmode=require", "", "disable", "disable"},
		{"mysql tls", "mysql://u:p@h:3306/d?tls=skip-verify", "", "", "skip-verify"},
		{"mysql none", "mysql://u:p@h:3306/d", "", "", "disable"},
	}
	for _, c := range cases {
		vars := map[string]string{}
		if c.setting != "" {
			vars["DB_SSL_MODE"] = c.setting
		}
		svc := VCAPService{Credentials: map[string]interface{}{DB_URI: c.uri}}
		got := cfDatabaseSSLMode(env.NewVarSet(env.WithMapLookup(vars)), svc, svc.Credentials)
		if got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestParseCFEnvsUsesServiceURITLS(t *testing.T) {
	vars := map[string]string{
		"VCAP_SERVICES": `{"pg": [ { "name": "db", "credentials": { "cacrt": "mockcert", "host": "h", "name": "d", "password": "p", "port": 5432, "username": "u", "uri": "postgres://u:p@h:5432/d?sslmode=verify-full" } } ] }`,
	}
	db := DatabaseConfig{}
	ok, err := ParseCFEnvs(&db, env.NewVarSet(env.WithMapLookup(vars)))
	if err != nil || !ok {
		t.Fatalf("ParseCFEnvs = %v, %v", ok, err)
	}
	if db.SSLMode != "verify-full" {
		t.Errorf("SSLMode = %q, want verify-full", db.SSLMode)
	}
	if db.SSLRootCertificate == "" {
		t.Error("the service CA must be used to verify the connection")
	}
}
