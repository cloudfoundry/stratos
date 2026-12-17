package kubernetes

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"

	restclient "k8s.io/client-go/rest"
	"k8s.io/client-go/transport"
)

const oidcAuthProviderName = "oidc"

// isolateOIDCProvider stops a client config from sharing client-go's OIDC
// credentials with other users.
//
// client-go keeps one OIDC auth provider per (cluster address, issuer URL,
// client ID) for the life of the process, and hands the first one built to
// every later config with the same three values, along with the tokens it was
// built from. The console builds configs for many users of one cluster, who
// normally share an issuer and client ID, so every user after the first would
// have sent the first user's token.
//
// The provider for a config is instead looked up under the cluster address
// plus a fingerprint of that config's own tokens, so it is shared only by
// requests made with the same stored credentials. It is still client-go's
// provider: it checks token expiry, finds the token endpoint from the issuer's
// discovery document and refreshes with the refresh token, and keeps the
// refreshed tokens for later requests. A config without an OIDC auth provider
// is left alone.
func isolateOIDCProvider(cfg *restclient.Config) error {
	if cfg == nil || cfg.AuthProvider == nil || cfg.AuthProvider.Name != oidcAuthProviderName {
		return nil
	}
	provider, err := restclient.GetAuthProvider(cfg.Host+"#"+providerFingerprint(cfg.AuthProvider.Config), cfg.AuthProvider, cfg.AuthConfigPersister)
	if err != nil {
		return err
	}
	cfg.WrapTransport = transport.Wrappers(cfg.WrapTransport, provider.WrapTransport)
	cfg.AuthProvider = nil
	return nil
}

// providerFingerprint is a stable hash of an auth provider's settings, which
// include its tokens. It is used only as a map key and never logged.
func providerFingerprint(settings map[string]string) string {
	keys := make([]string, 0, len(settings))
	for k := range settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	h := sha256.New()
	for _, k := range keys {
		h.Write([]byte(k))
		h.Write([]byte{0})
		h.Write([]byte(settings[k]))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}
