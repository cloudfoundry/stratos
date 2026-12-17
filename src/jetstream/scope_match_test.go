package main

import (
	"encoding/base64"
	"encoding/json"
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/testutils"
	"github.com/stretchr/testify/require"
)

// unsignedTestToken builds a token string with the given scopes in its body.
func unsignedTestToken(t *testing.T, scopes ...string) string {
	body, err := json.Marshal(map[string]any{"scope": scopes, "user_id": "u1", "user_name": "user"})
	require.NoError(t, err)
	return "bearer h." + base64.RawStdEncoding.EncodeToString(body) + ".s"
}

func cfAdminFor(t *testing.T, scopes ...string) bool {
	req := setupMockReq("GET", "", nil)
	_, _, _, pp, db, mock := setupHTTPTest(req)
	defer db.Close()
	mock.ExpectQuery(selectFromCNSIs).WillReturnRows(testutils.GetCNSIRows(testutils.GetTestCNSIRecord()))
	user, ok := pp.GetCNSIUserFromOAuthToken(testutils.MockCNSIGUID, &api.TokenRecord{AuthToken: unsignedTestToken(t, scopes...)})
	require.True(t, ok)
	return user.Admin
}

// A Cloud Foundry admin is a scope that equals the admin scope; a longer name
// that holds it as a part is not, while a read-only admin still counts.
func TestCFAdminScopeMatchIsExact(t *testing.T) {
	require.True(t, cfAdminFor(t, "openid", "cloud_controller.admin"))
	require.True(t, cfAdminFor(t, "cloud_controller.admin_read_only"))
	require.False(t, cfAdminFor(t, "openid", "cloud_controller.administrator"))
	require.False(t, cfAdminFor(t, "my.cloud_controller.admin"))
}

func TestStratosAdminScopeMatchIsExact(t *testing.T) {
	require.True(t, api.IsConsoleAdmin([]string{"stratos.admin"}, "stratos.admin"))
	require.False(t, api.IsConsoleAdmin([]string{"stratos.admin.readonly"}, "stratos.admin"))
}
