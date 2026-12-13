package main

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"testing"

	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
	mock_api "github.com/cloudfoundry/stratos/src/jetstream/api/mock"
	mock_apikeys "github.com/cloudfoundry/stratos/src/jetstream/repository/apikeys/mock"
)

// ownerChecking adds the owner check to the generated auth mock.
type ownerChecking struct {
	*mock_api.MockStratosAuth
	err error
}

func (o ownerChecking) VerifyAPIKeyOwner(string) error { return o.err }

func runKeyMiddleware(t *testing.T, ownerErr error) (*echo.Context, bool, interface{ Header() http.Header }, *portalProxy) {
	t.Helper()
	slog.SetDefault(slog.New(slog.NewTextHandler(io.Discard, nil)))
	ctrl := gomock.NewController(t)
	repo := mock_apikeys.NewMockRepository(ctrl)
	pp := makeMockServer(repo, ownerChecking{mock_api.NewMockStratosAuth(ctrl), ownerErr})
	t.Cleanup(func() { _ = pp.DatabaseConnectionPool.Close() })
	pp.Config.APIKeysEnabled = config.APIKeysConfigEnum.AllUsers

	key := &api.APIKey{UserGUID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", GUID: "00000000-0000-0000-0000-000000000000"}
	repo.EXPECT().GetAPIKeyBySecret("secret").Return(key, nil)
	if ownerErr == nil {
		repo.EXPECT().UpdateAPIKeyLastUsed(key.GUID, false).Return(nil)
	}

	ctx, rec := makeNewRequest()
	ctx.Request().Header.Add("Authentication", "Bearer secret")
	called := false
	require.NoError(t, pp.apiKeyMiddleware(func(c *echo.Context) error { called = true; return nil })(ctx))
	return ctx, called, rec, pp
}

func TestAPIKeyIdentityStaysOutOfTheSavedSession(t *testing.T) {
	ctx, called, rec, pp := runKeyMiddleware(t, nil)
	require.True(t, called)
	require.Equal(t, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", ctx.Get("user_id"))

	// Handlers that read the session still see the key's owner ...
	uid, err := pp.GetSessionStringValue(ctx, "user_id")
	require.NoError(t, err)
	require.Equal(t, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", uid)

	// ... but nothing is saved and no cookie is issued.
	require.Nil(t, ctx.Get(jetStreamSessionContextUpdatedKey))
	require.Empty(t, rec.Header().Values("Set-Cookie"))
}

func TestAPIKeyRefusedWhenOwnerCannotBeVerified(t *testing.T) {
	ctx, called, _, _ := runKeyMiddleware(t, errors.New("refresh token rejected"))
	require.True(t, called, "the request goes on, unauthenticated")
	require.Nil(t, ctx.Get("user_id"))
	require.Nil(t, ctx.Get(APIKeySkipperContextKey))
}
