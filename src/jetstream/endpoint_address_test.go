package main

import (
	"testing"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
	mock_api "github.com/cloudfoundry/stratos/src/jetstream/api/mock"
	"github.com/stretchr/testify/require"
	"go.uber.org/mock/gomock"
)

func TestCheckEndpointAddress(t *testing.T) {
	for _, blocked := range []string{"https://127.0.0.1:8443", "http://169.254.169.254/latest", "https://[::1]", "https://0.0.0.0"} {
		require.Error(t, checkEndpointAddress(blocked), blocked)
	}
	for _, ok := range []string{"https://10.1.2.3", "https://192.168.0.5:8443", "https://93.184.216.34"} {
		require.NoError(t, checkEndpointAddress(ok), ok)
	}
}

// A user who is not a Stratos administrator cannot register an endpoint on a
// loopback address; an administrator still can.
func TestRegisterLoopbackEndpointNeedsAnAdmin(t *testing.T) {
	ctrl := gomock.NewController(t)
	defer ctrl.Finish()
	auth := mock_api.NewMockStratosAuth(ctrl)
	pp, db, _ := setupPortalProxyWithAuthService(auth)
	defer db.Close()
	pp.endpointAddressCheck = nil // the real check
	pp.GetConfig().UserEndpointsEnabled = config.UserEndpointsConfigEnum.Enabled

	auth.EXPECT().GetUser("plain").Return(&api.ConnectedUser{GUID: "plain"}, nil)
	called := false
	fetch := func(string, bool, string) (api.CNSIRecord, interface{}, error) {
		called = true
		return api.CNSIRecord{}, nil, nil
	}
	_, err := pp.DoRegisterEndpoint("n", "https://127.0.0.1:8443", true, "", "", "plain", false, "", false, "", fetch)
	require.Error(t, err)
	require.False(t, called, "the endpoint must not be contacted")
	require.Contains(t, err.Error(), "127.0.0.1")

	auth.EXPECT().GetUser("admin").Return(&api.ConnectedUser{GUID: "admin", Admin: true}, nil)
	_, _ = pp.DoRegisterEndpoint("n", "https://127.0.0.1:8443", true, "", "", "admin", false, "", false, "", fetch)
	require.True(t, called, "an administrator may register it")
}
