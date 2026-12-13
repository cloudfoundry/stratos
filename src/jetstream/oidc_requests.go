package main

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/tokens"
)

func (p *portalProxy) DoOidcFlowRequest(cnsiRequest *api.CNSIRequest, req *http.Request) (*http.Response, error) {
	slog.Debug("DoOidcFlowRequest")

	authHandler := p.OAuthHandlerFunc(cnsiRequest, req, p.RefreshOidcToken)
	return p.DoAuthFlowRequest(cnsiRequest, req, authHandler)
}

func (p *portalProxy) RefreshOidcToken(skipSSLValidation bool, cnsiGUID, userGUID, client, clientSecret, tokenEndpoint string) (t api.TokenRecord, err error) {
	slog.Debug("RefreshOidcToken", "endpoint", cnsiGUID, "user", userGUID)
	userToken, ok := p.GetCNSITokenRecordWithDisconnected(cnsiGUID, userGUID)
	if !ok {
		return t, fmt.Errorf("info could not be found for user with GUID %s", userGUID)
	}

	tokenEndpointWithPath := fmt.Sprintf("%s/oauth/token", tokenEndpoint)

	// Parse out token metadata is there is some, and override some of theser parameters

	var scopes string
	// An issuer taken from the stored metadata came from a user's kubeconfig:
	// it is checked, contacted through the guarded client, and never sent the
	// endpoint's own client credentials.
	userIssuer := false

	// not logged: raw metadata JSON includes the OAuth client secret
	// log.Info(userToken.Metadata)
	if len(userToken.Metadata) > 0 {
		metadata := &api.OAuth2Metadata{}
		if err := json.Unmarshal([]byte(userToken.Metadata), metadata); err == nil {
			// not logged: struct and ClientSecret carry the OAuth client secret
			// log.Info(metadata)
			// log.Info(metadata.ClientSecret)
			slog.Info("OIDC token refresh (client secret not logged)", "clientID", metadata.ClientID)

			if len(metadata.IssuerURL) > 0 {
				if issuerErr := api.ValidateOIDCIssuerURL(metadata.IssuerURL); issuerErr != nil {
					return t, fmt.Errorf("token refresh refused: %v", issuerErr)
				}
				userIssuer = true
				client, clientSecret = "", ""
				tokenEndpoint = metadata.IssuerURL
				tokenEndpointWithPath = fmt.Sprintf("%s/token", tokenEndpoint)
			}
			if len(metadata.ClientID) > 0 {
				client = metadata.ClientID
			}
			if len(metadata.ClientSecret) > 0 {
				clientSecret = metadata.ClientSecret
			}
		}
	}

	// As in the OAuth refresh path: the endpoint's CA has to reach its token
	// server, or a foundation with a private CA cannot refresh.
	caCert := ""
	if rec, recErr := p.GetCNSIRecord(cnsiGUID); recErr == nil {
		caCert = rec.CACert
	}

	uaaRes, err := p.getUAATokenWithRefreshTokenFrom(skipSSLValidation, caCert, userToken.RefreshToken, client, clientSecret, tokenEndpointWithPath, scopes, userIssuer)
	if err != nil {
		return t, fmt.Errorf("token refresh request failed: %v", err)
	}

	u, err := p.GetUserTokenInfo(uaaRes.IDToken)
	if err != nil {
		return t, fmt.Errorf("could not get user token info from id token")
	}

	u.UserGUID = userGUID

	tokenRecord := p.InitEndpointTokenRecord(u.TokenExpiry, uaaRes.AccessToken, uaaRes.RefreshToken, userToken.Disconnected)
	tokenRecord.AuthType = api.AuthTypeOIDC
	// Copy across the metadata from the original token
	tokenRecord.Metadata = userToken.Metadata

	// Save under the owner of the row that was read, so refreshing a
	// system-shared token updates it instead of copying it to this user.
	owner := userGUID
	if userToken.SystemShared {
		owner = tokens.SystemSharedUserGuid
	}
	err = p.setCNSITokenRecord(cnsiGUID, owner, tokenRecord)
	if err != nil {
		return t, fmt.Errorf("couldn't save new token: %v", err)
	}

	return tokenRecord, nil
}
