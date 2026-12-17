package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/oauth2"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/repository/tokens"
)

func (p *portalProxy) DoOidcFlowRequest(cnsiRequest *api.CNSIRequest, req *http.Request) (*http.Response, error) {
	slog.Debug("DoOidcFlowRequest")

	authHandler := p.OAuthHandlerFunc(cnsiRequest, req, p.RefreshOidcToken)
	return p.DoAuthFlowRequest(cnsiRequest, req, authHandler)
}

// RefreshOidcToken refreshes a Kubernetes endpoint's OIDC login. The token it
// saves and returns is the ID token, which is what the Kubernetes API server
// accepts and what connecting the endpoint stored.
func (p *portalProxy) RefreshOidcToken(skipSSLValidation bool, cnsiGUID, userGUID, client, clientSecret, tokenEndpoint string) (t api.TokenRecord, err error) {
	slog.Debug("RefreshOidcToken", "endpoint", cnsiGUID, "user", userGUID)
	before, ok := p.GetCNSITokenRecordWithDisconnected(cnsiGUID, userGUID)
	if !ok {
		return t, fmt.Errorf("info could not be found for user with GUID %s", userGUID)
	}

	// The row's owner: refreshing a system-shared token updates the shared row
	// instead of copying it to this user.
	owner := userGUID
	if before.SystemShared {
		owner = tokens.SystemSharedUserGuid
	}

	// One refresh at a time for a row: an identity provider that rotates
	// refresh tokens takes each one once, so a request that waited here uses
	// the token the request before it saved.
	mu := refreshMutex(cnsiGUID, owner)
	mu.Lock()
	defer mu.Unlock()
	userToken, ok := p.GetCNSITokenRecordWithDisconnected(cnsiGUID, userGUID)
	if !ok {
		return t, fmt.Errorf("info could not be found for user with GUID %s", userGUID)
	}
	if userToken.AuthToken != before.AuthToken {
		return userToken, nil
	}

	// not logged: the metadata includes the OAuth client secret
	metadata := api.OAuth2Metadata{}
	if len(userToken.Metadata) > 0 {
		if err := json.Unmarshal([]byte(userToken.Metadata), &metadata); err != nil {
			slog.Warn("could not read the OIDC token metadata", "endpoint", cnsiGUID, "user", userGUID)
			metadata = api.OAuth2Metadata{}
		}
	}

	var idToken, refreshToken string
	if len(metadata.IssuerURL) > 0 {
		// The issuer came from a user's kubeconfig: it is checked, contacted
		// through the guarded client, and never sent the endpoint's own client
		// credentials.
		if err := api.ValidateOIDCIssuerURL(metadata.IssuerURL); err != nil {
			return t, fmt.Errorf("token refresh refused: %v", err)
		}
		h := p.GetGuardedHttpClient(skipSSLValidation)
		idToken, refreshToken, err = refreshFromIssuer(&h, metadata.IssuerURL, metadata.ClientID, metadata.ClientSecret, userToken.RefreshToken)
		if err != nil {
			return t, fmt.Errorf("token refresh request failed: %w", err)
		}
	} else {
		if len(metadata.ClientID) > 0 {
			client = metadata.ClientID
		}
		if len(metadata.ClientSecret) > 0 {
			clientSecret = metadata.ClientSecret
		}
		// As in the OAuth refresh path: the endpoint's CA has to reach its
		// token server, or a foundation with a private CA cannot refresh.
		caCert := ""
		if rec, recErr := p.GetCNSIRecord(cnsiGUID); recErr == nil {
			caCert = rec.CACert
		}
		uaaRes, err := p.getUAATokenWithRefreshToken(skipSSLValidation, caCert, userToken.RefreshToken, client, clientSecret, tokenEndpoint+"/oauth/token", "")
		if err != nil {
			return t, fmt.Errorf("token refresh request failed: %w", err)
		}
		idToken, refreshToken = uaaRes.IDToken, uaaRes.RefreshToken
		if refreshToken == "" {
			// Not rotated: the one just used stays valid (RFC 6749 section 6).
			refreshToken = userToken.RefreshToken
		}
	}

	u, err := p.GetUserTokenInfo(idToken)
	if err != nil {
		return t, fmt.Errorf("could not get user token info from id token: %w", err)
	}

	tokenRecord := p.InitEndpointTokenRecord(u.TokenExpiry, idToken, refreshToken, userToken.Disconnected)
	tokenRecord.AuthType = api.AuthTypeOIDC
	// Copy across the metadata from the original token
	tokenRecord.Metadata = userToken.Metadata

	if err := p.setCNSITokenRecord(cnsiGUID, owner, tokenRecord); err != nil {
		return t, fmt.Errorf("couldn't save new token: %v", err)
	}

	return tokenRecord, nil
}

// refreshFromIssuer refreshes a login with the identity provider at issuer, the
// way the Kubernetes client library does: at the token endpoint its discovery
// document names. It returns the new ID token and the refresh token to keep,
// which is the old one when the provider does not rotate it.
func refreshFromIssuer(h *http.Client, issuer, clientID, clientSecret, refreshToken string) (string, string, error) {
	tokenURL, err := discoverTokenEndpoint(h, issuer)
	if err != nil {
		return "", "", err
	}

	conf := oauth2.Config{ClientID: clientID, ClientSecret: clientSecret, Endpoint: oauth2.Endpoint{TokenURL: tokenURL}}
	ctx := context.WithValue(context.Background(), oauth2.HTTPClient, h)
	token, err := conf.TokenSource(ctx, &oauth2.Token{RefreshToken: refreshToken}).Token()
	if err != nil {
		return "", "", err
	}
	idToken, _ := token.Extra("id_token").(string)
	if idToken == "" {
		return "", "", errors.New("the identity provider returned no ID token")
	}
	return idToken, token.RefreshToken, nil
}

// discoverTokenEndpoint reads the token endpoint from the issuer's OpenID
// Connect discovery document.
func discoverTokenEndpoint(h *http.Client, issuer string) (string, error) {
	res, err := h.Get(strings.TrimSuffix(issuer, "/") + "/.well-known/openid-configuration")
	if err != nil {
		return "", fmt.Errorf("could not read the OIDC discovery document: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("could not read the OIDC discovery document: %s", res.Status)
	}

	var doc struct {
		TokenEndpoint string `json:"token_endpoint"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&doc); err != nil {
		return "", fmt.Errorf("could not read the OIDC discovery document: %w", err)
	}
	// The client secret and the refresh token are sent to it. Its address is
	// checked by the guarded client.
	if u, err := url.Parse(doc.TokenEndpoint); err != nil || u.Scheme != "https" || u.Host == "" {
		return "", errors.New("the OIDC discovery document must name an https token endpoint")
	}
	return doc.TokenEndpoint, nil
}
