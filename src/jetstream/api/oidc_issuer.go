package api

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
)

// ValidateOIDCIssuerURL checks an OIDC issuer URL that came from a user's
// kubeconfig before Jetstream, or a library acting for it, contacts it. The
// issuer must be an https URL with a host, and that host must not be a
// loopback, link-local or unspecified address (which includes the cloud
// metadata address). Private ranges are allowed: an identity provider can
// live inside the network.
func ValidateOIDCIssuerURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("invalid OIDC issuer URL: %w", err)
	}
	if u.Scheme != "https" {
		return errors.New("OIDC issuer URL must use https")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("OIDC issuer URL must not contain credentials, a query or a fragment")
	}
	host := u.Hostname()
	if host == "" {
		return errors.New("OIDC issuer URL has no host")
	}
	lower := strings.ToLower(host)
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") {
		return errors.New("OIDC issuer URL must not point at the local machine")
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
			ip.IsUnspecified() || ip.IsMulticast() {
			return errors.New("OIDC issuer URL must not point at a local or link-local address")
		}
	}
	return nil
}
