package cfapppush

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
)

// defaultGitCloneSchemes are the URL schemes a clone may use when
// GIT_CLONE_ALLOWED_SCHEMES is not set.
var defaultGitCloneSchemes = []string{"http", "https"}

func gitCloneSchemes(configured []string) []string {
	if len(configured) == 0 {
		return defaultGitCloneSchemes
	}
	return configured
}

// lookupHost resolves a host name; replaced in tests.
var lookupHost = net.LookupIP

// isBlockedCloneIP reports an address a clone may not connect to; replaced in
// tests, which serve from the loopback address.
var isBlockedCloneIP = func(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsUnspecified() || ip.IsMulticast()
}

// validateCloneURL checks a repository URL supplied by a user before git is
// run on it: the scheme must be one of the allowed schemes (so local paths
// and file:// URLs are refused) and the host must not be, or resolve to, a
// loopback, link-local or unspecified address. Private (RFC1918) addresses
// are allowed: internal Git servers are a normal use.
func validateCloneURL(raw string, allowedSchemes []string) error {
	_, err := checkCloneURL(raw, allowedSchemes)
	return err
}

// checkCloneURL is validateCloneURL that also returns the addresses it
// checked, as a curl "HOST:PORT:ADDRESS[,ADDRESS]" resolve entry, or "" when
// the host is an address already, or did not resolve. Handing the entry to
// git (http.curloptResolve) makes git connect to the addresses that were
// checked instead of looking the name up again.
func checkCloneURL(raw string, allowedSchemes []string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", errors.New("the repository URL is not valid")
	}
	scheme := strings.ToLower(u.Scheme)
	allowed := false
	for _, s := range allowedSchemes {
		if strings.EqualFold(strings.TrimSpace(s), scheme) {
			allowed = true
		}
	}
	if scheme == "" || !allowed {
		return "", fmt.Errorf("repository URL scheme %q is not allowed", u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return "", errors.New("the repository URL has no host")
	}
	lower := strings.ToLower(host)
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") {
		return "", errors.New("the repository host is not allowed")
	}
	if ip := net.ParseIP(host); ip != nil {
		if isBlockedCloneIP(ip) {
			return "", errors.New("the repository host is not allowed")
		}
		return "", nil
	}
	ips, err := lookupHost(host)
	if err != nil {
		// Let git report an unresolvable host in its usual way.
		return "", nil
	}
	var addrs []string
	for _, ip := range ips {
		if isBlockedCloneIP(ip) {
			return "", errors.New("the repository host is not allowed")
		}
		if ip.To4() == nil {
			addrs = append(addrs, "["+ip.String()+"]")
		} else {
			addrs = append(addrs, ip.String())
		}
	}
	if len(addrs) == 0 || (scheme != "http" && scheme != "https") {
		return "", nil
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[scheme]
	}
	return host + ":" + port + ":" + strings.Join(addrs, ","), nil
}

// credentialsMayBeSentTo reports whether the credentials of a Git endpoint
// may be attached to a clone URL: only when the URL is on the endpoint's own
// host (github.com for the GitHub API host api.github.com).
func credentialsMayBeSentTo(cloneURL *url.URL, endpointHost string) bool {
	host := strings.ToLower(cloneURL.Hostname())
	endpointHost = strings.ToLower(endpointHost)
	if host == "" || endpointHost == "" {
		return false
	}
	if host == endpointHost {
		return true
	}
	return endpointHost == "api.github.com" && host == "github.com"
}
