package cfapppush

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// defaultGitMaxRedirects is how many redirects a repository URL may pass
// through before the clone. CF_PUSH_GIT_MAX_REDIRECTS changes it.
const defaultGitMaxRedirects = 5

// redirectProbeTimeout bounds one request of the redirect check.
const redirectProbeTimeout = 30 * time.Second

// followCloneRedirects works out where a clone of rawURL really goes. Git
// follows a redirect of its first request to any host without asking us, and
// then uses the new address for the rest of the clone, so the host a
// redirect leads to would not have been checked. The same first request is
// made here instead, one hop at a time: every address a hop names goes
// through checkCloneURL, and the request connects to the addresses that
// were checked. The URL that results is the one to clone, with git told not
// to follow redirects itself.
//
// Only an http(s) URL is probed; any other URL, a probe that cannot be made
// (the host may only answer git, or be down), and an answer that is not a
// redirect all leave rawURL as it was. A redirect to another host is refused
// when credentials are in use, as they were meant for the first host.
func followCloneRedirects(rawURL string, schemes []string, skipSSL bool, maxRedirects int64, hasCredentials bool) (string, string, error) {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return rawURL, "", nil
	}
	if maxRedirects <= 0 {
		maxRedirects = defaultGitMaxRedirects
	}
	original := u.Hostname()
	hasCredentials = hasCredentials || u.User != nil

	current := u
	var pin string
	for hop := int64(0); ; hop++ {
		pin, err = checkCloneURL(current.String(), schemes)
		if err != nil {
			return "", "", err
		}
		if hop > maxRedirects {
			return "", "", fmt.Errorf("the repository URL redirects more than %d times", maxRedirects)
		}
		location, ok := probeRedirect(current, pin, skipSSL)
		if !ok {
			return current.String(), pin, nil
		}
		next, err := url.Parse(location)
		if err != nil {
			return "", "", errors.New("the repository URL redirects to an address that is not valid")
		}
		next = current.ResolveReference(next)
		next.Path = strings.TrimSuffix(next.Path, "/info/refs")
		next.RawPath = ""
		next.RawQuery = ""
		next.Fragment = ""
		if hasCredentials && !strings.EqualFold(next.Hostname(), original) {
			return "", "", errors.New("the repository URL redirects to another host, which would receive its credentials")
		}
		if hasCredentials && current.User != nil {
			next.User = current.User
		}
		current = next
	}
}

// probeRedirect makes git's first request to u (no credentials, no body
// read) and returns the Location of a redirect answer.
func probeRedirect(u *url.URL, pin string, skipSSL bool) (string, bool) {
	probe := *u
	probe.User = nil
	probe.Path = strings.TrimSuffix(probe.Path, "/") + "/info/refs"
	probe.RawPath = ""
	probe.RawQuery = "service=git-upload-pack"

	ctx, cancel := context.WithTimeout(context.Background(), redirectProbeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, probe.String(), nil)
	if err != nil {
		return "", false
	}
	transport := &http.Transport{
		Proxy:           http.ProxyFromEnvironment,
		TLSClientConfig: &tls.Config{InsecureSkipVerify: skipSSL}, //nolint:gosec // follows the endpoint's own setting
		DialContext:     pinnedDialer(pin),
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", false
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	switch resp.StatusCode {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther,
		http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		if loc := resp.Header.Get("Location"); loc != "" {
			return loc, true
		}
	}
	return "", false
}

// pinnedDialer dials the addresses of a resolve entry ("HOST:PORT:ADDR,...")
// for that host and port, and resolves anything else as usual.
func pinnedDialer(pin string) func(context.Context, string, string) (net.Conn, error) {
	var d net.Dialer
	parts := strings.SplitN(pin, ":", 3)
	if len(parts) != 3 {
		return d.DialContext
	}
	hostPort := net.JoinHostPort(parts[0], parts[1])
	addrs := strings.Split(parts[2], ",")
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if !strings.EqualFold(addr, hostPort) {
			return d.DialContext(ctx, network, addr)
		}
		var lastErr error
		for _, a := range addrs {
			conn, err := d.DialContext(ctx, network, net.JoinHostPort(strings.Trim(a, "[]"), parts[1]))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		return nil, lastErr
	}
}
