package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

const (
	gkeConfigType       = "authorized_user"
	googleOAuthEndpoint = "https://www.googleapis.com/oauth2/v4/token"
)

// GKEConfig is the format of the config file we expect for GKE authentication
type GKEConfig struct {
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	RefreshToken string `json:"refresh_token"`
	Type         string `json:"type"`
	Email        string `json:"email"`
}

// GKEKubeAuth is GKE Authentication for Kubernetes
type GKEKubeAuth struct {
	portalProxy api.PortalProxy
}

const authConnectTypeGKE = "gke-auth"

// InitGKEKubeAuth creates a GKEKubeAuth
func InitGKEKubeAuth(portalProxy api.PortalProxy) KubeAuthProvider {
	return &GKEKubeAuth{portalProxy: portalProxy}
}

// GetName returns the provider name
func (c *GKEKubeAuth) GetName() string {
	return authConnectTypeGKE
}

func (c *GKEKubeAuth) AddAuthInfo(info *clientcmdapi.AuthInfo, tokenRec api.TokenRecord) error {
	gkeInfo := &GKEConfig{}
	err := json.Unmarshal([]byte(tokenRec.RefreshToken), &gkeInfo)
	if err != nil {
		return err
	}

	info.Token = tokenRec.AuthToken
	return nil
}

// FetchToken will create a token for the GKE Authentication using the POSTed data
func (c *GKEKubeAuth) FetchToken(cnsiRecord api.CNSIRecord, ec *echo.Context) (*api.TokenRecord, *api.CNSIRecord, error) {
	slog.Debug("FetchToken (GKE)", "endpoint", cnsiRecord.GUID)

	body := ec.FormValue("gkeconfig")
	if len(body) == 0 {
		return nil, nil, errors.New("GKE configuration is required")
	}

	gkeInfo := &GKEConfig{}
	err := json.Unmarshal([]byte(body), &gkeInfo)
	if err != nil {
		return nil, nil, err
	}

	// Type needs to be "authorized_user"
	if gkeInfo.Type != gkeConfigType || len(gkeInfo.RefreshToken) == 0 {
		return nil, nil, errors.New("Invalid configuration file")
	}

	oauthToken, err := c.refreshGKEToken(gkeInfo.ClientID, gkeInfo.ClientSecret, gkeInfo.RefreshToken)
	if err != nil {
		return nil, nil, fmt.Errorf("Could not refresh the GKE token: %v+", err)
	}

	claims, err := jwtClaims([]byte(oauthToken.IDToken))
	if err != nil {
		const msg = "can not parse the GKE JWT access token"
		slog.Error(msg, "endpoint", cnsiRecord.GUID, "error", err)
		return nil, nil, fmt.Errorf("%s: %w", msg, err)
	}

	email := claims["email"]
	if emailAddress, ok := email.(string); ok {
		gkeInfo.Email = emailAddress
	}

	tokenInfo, err := json.Marshal(gkeInfo)
	if err != nil {
		return nil, nil, err
	}

	// Create a new token record - we need to store the client ID and secret as well, so cheekily use the refresh token for this
	tokenRecord := c.portalProxy.InitEndpointTokenRecord(0, oauthToken.AccessToken, string(tokenInfo), false)
	tokenRecord.AuthType = authConnectTypeGKE
	return &tokenRecord, &cnsiRecord, nil
}

// GetUserFromToken gets the username from the GKE Token
func (c *GKEKubeAuth) GetUserFromToken(cnsiGUID string, tokenRecord *api.TokenRecord) (*api.ConnectedUser, bool) {
	slog.Debug("GetUserFromToken (GKE)", "endpoint", cnsiGUID, "token", tokenRecord.TokenGUID)

	gkeInfo := &GKEConfig{}
	err := json.Unmarshal([]byte(tokenRecord.RefreshToken), &gkeInfo)
	if err != nil {
		return nil, false
	}

	return &api.ConnectedUser{
		GUID: gkeInfo.Email,
		Name: gkeInfo.Email,
	}, true
}

func (c *GKEKubeAuth) DoFlowRequest(cnsiRequest *api.CNSIRequest, req *http.Request) (*http.Response, error) {
	slog.Debug("doGKEFlowRequest", "endpoint", cnsiRequest.GUID, "user", cnsiRequest.UserGUID)

	authHandler := c.portalProxy.OAuthHandlerFunc(cnsiRequest, req, c.RefreshGKEToken)
	return c.portalProxy.DoAuthFlowRequest(cnsiRequest, req, authHandler)
}

// RefreshGKEToken will refresh a GKE token
func (c *GKEKubeAuth) RefreshGKEToken(skipSSLValidation bool, cnsiGUID, userGUID, client, clientSecret, tokenEndpoint string) (t api.TokenRecord, err error) {
	slog.Debug("RefreshGKEToken", "endpoint", cnsiGUID, "user", userGUID)
	now := time.Now()

	userToken, ok := c.portalProxy.GetCNSITokenRecordWithDisconnected(cnsiGUID, userGUID)
	if !ok {
		return t, fmt.Errorf("Info could not be found for user with GUID %s", userGUID)
	}

	// Refresh token is the GKE info
	var gkeInfo GKEConfig
	err = json.Unmarshal([]byte(userToken.RefreshToken), &gkeInfo)
	if err != nil {
		return userToken, fmt.Errorf("Could not get the GKE info from the refresh token: %v+", err)
	}

	oauthToken, err := c.refreshGKEToken(gkeInfo.ClientID, gkeInfo.ClientSecret, gkeInfo.RefreshToken)
	if err != nil {
		return userToken, fmt.Errorf("Could not refresh the GKE token: %v+", err)
	}

	userToken.AuthToken = oauthToken.AccessToken

	duration := time.Duration(oauthToken.ExpiresIn) * time.Second
	expiry := now.Add(duration).Unix()
	userToken.TokenExpiry = expiry

	return userToken, nil
}

func (c *GKEKubeAuth) refreshGKEToken(clientID, clientSecret, refreshToken string) (u api.UAAResponse, err error) {
	slog.Debug("refreshGKEToken")
	tokenInfo := api.UAAResponse{}

	// Go and get a new access token. The endpoint is Google's, so always
	// verify it; the cluster's Skip SSL setting does not apply here.
	httpClient := c.portalProxy.GetHttpClient(false, "")
	body := fmt.Sprintf("client_secret=%s&refresh_token=%s&client_id=%s&grant_type=refresh_token", url.QueryEscape(clientSecret), url.QueryEscape(refreshToken), url.QueryEscape(clientID))
	resp, err := httpClient.Post(googleOAuthEndpoint, "application/x-www-form-urlencoded", strings.NewReader(body))
	if err != nil {
		return tokenInfo, err
	}

	// Check status code
	if resp.StatusCode != 200 {
		return tokenInfo, fmt.Errorf("Failed to get access token: %s", resp.Status)
	}

	// Parse the response
	defer func() { _ = resp.Body.Close() }()
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return tokenInfo, err
	}

	err = json.Unmarshal(respBody, &tokenInfo)
	return tokenInfo, err
}

func (c *GKEKubeAuth) RegisterJetstreamAuthType(portal api.PortalProxy) {
	// Register auth type with Jetstream
	c.portalProxy.AddAuthProvider(c.GetName(), api.AuthProvider{
		Handler:  c.DoFlowRequest,
		UserInfo: c.GetUserFromToken,
	})
}
