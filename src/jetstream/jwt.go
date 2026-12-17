package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
)

// GetUserTokenInfo reads the claims of a token WITHOUT checking its signature
// or lifetime. It is for tokens Stratos already holds: ones that were verified
// when they arrived (see verifyUAAToken) and were stored, and ones whose claims
// only fill in a display or expiry field. A token that has just come back from
// a UAA and that decides who the user is must go through verifyUAAToken.
func (p *portalProxy) GetUserTokenInfo(tok string) (u *api.JWTUserTokenInfo, err error) {
	slog.Debug("getUserTokenInfo")
	accessToken := strings.TrimPrefix(tok, "bearer ")
	splits := strings.Split(accessToken, ".")

	if len(splits) < 3 {
		return u, errors.New("token was poorly formed")
	}

	decoded, err := base64.RawURLEncoding.DecodeString(splits[1])
	if err != nil {
		return u, errors.New("unable to decode token string")
	}

	if err = json.Unmarshal(decoded, &u); err != nil {
		return u, errors.New("failed to unmarshall decoded token")
	}

	return u, err
}
