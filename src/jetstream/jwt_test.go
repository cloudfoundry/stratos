package main

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestGetUserTokenInfo(t *testing.T) {
	t.Parallel()
	pp := setupPortalProxy(nil)
	_, err := pp.GetUserTokenInfo(mockUAAToken)
	if err != nil {
		t.Errorf("Unable to get user token info: %v", err)
	}
}

func TestGetUserTokenInfoNonsenseToken(t *testing.T) {
	t.Parallel()
	pp := setupPortalProxy(nil)
	_, err := pp.GetUserTokenInfo("not a valid token, yo")
	if err == nil {
		t.Error("Should not get user token info from invalid token")
	}
}

func TestGetUserTokenInfoBadToken(t *testing.T) {
	t.Parallel()
	pp := setupPortalProxy(nil)
	_, err := pp.GetUserTokenInfo("this.will.notworkeither")
	if err == nil {
		t.Error("Should not get user token info from invalid token")
	}
}

// A JWT is base64url encoded: a name outside ASCII can put - and _ in it.
func TestGetUserTokenInfoReadsBase64URL(t *testing.T) {
	t.Parallel()
	pp := setupPortalProxy(nil)
	claims := base64.RawURLEncoding.EncodeToString([]byte(`{"user_name":"Zoë ÿþ ??>>"}`))
	if !strings.ContainsAny(claims, "-_") {
		t.Fatal("the sample must use the characters base64url changes")
	}
	u, err := pp.GetUserTokenInfo("e30." + claims + ".sig")
	if err != nil {
		t.Fatalf("Unable to get user token info: %v", err)
	}
	if u.UserName != "Zoë ÿþ ??>>" {
		t.Errorf("read user name %q", u.UserName)
	}
}
