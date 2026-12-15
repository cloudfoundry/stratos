package vulnscan

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/require"
)

// scannerStub is a scanner test server that records what it receives and
// answers each request with the next status (the last one repeats).
type scannerStub struct {
	*httptest.Server
	mu       sync.Mutex
	statuses []int
	body     string
	headers  []http.Header
	paths    []string // path and query of each request
}

func newScanner(t *testing.T, statuses ...int) *scannerStub {
	s := unstartedScanner(t, statuses...)
	s.StartTLS()
	return s
}

// newPlainScanner is a scanner stub on plain HTTP.
func newPlainScanner(t *testing.T, statuses ...int) *scannerStub {
	s := unstartedScanner(t, statuses...)
	s.Start()
	return s
}

func unstartedScanner(t *testing.T, statuses ...int) *scannerStub {
	s := &scannerStub{statuses: statuses, body: `{"ok":true}`}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		n := len(s.headers)
		s.headers = append(s.headers, r.Header.Clone())
		s.paths = append(s.paths, r.URL.RequestURI())
		status := s.statuses[min(n, len(s.statuses)-1)]
		body := s.body
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	// Refused handshakes are the point of some tests: keep them quiet.
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	t.Cleanup(s.Close)
	return s
}

func (s *scannerStub) requests() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.headers)
}

func (s *scannerStub) auth() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, h := range s.headers {
		out = append(out, h.Get("Authorization"))
	}
	return out
}

// scannerRecord registers the stub as a scanner endpoint trusting its CA.
func scannerRecord(guid string, s *httptest.Server) *api.CNSIRecord {
	u, _ := url.Parse(s.URL)
	return &api.CNSIRecord{GUID: guid, Name: guid, CNSIType: EndpointType, APIEndpoint: u, CACert: caPEM(s)}
}

// echoCtx is a browser request to Stratos: it carries the session cookie
// and the XSRF header, which must never reach a scanner.
func echoCtx(method, target, body string) *echo.Context {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	req.Header.Set("Cookie", "console-session=session-secret")
	req.Header.Set("X-Xsrf-Token", "xsrf-secret")
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	return echo.New().NewContext(req, httptest.NewRecorder())
}

func sendTo(t *testing.T, p *stubProxy, s *httptest.Server, method, path, body string) (*http.Response, error) {
	t.Helper()
	v := &Vulnscan{portalProxy: p}
	res, err := v.send(echoCtx(method, "/pp/v1/vulnscan/cf"+path, body), p.cf, *scannerRecord("s1", s),
		"user-1", method, path, []byte(body), "application/json")
	if res != nil {
		t.Cleanup(func() { _ = res.Body.Close() })
	}
	return res, err
}

func TestSendSendsOnlyTokenAndContentHeaders(t *testing.T) {
	s := newScanner(t, http.StatusOK)
	p := newProxy()

	res, err := sendTo(t, p, s.Server, http.MethodPost, "/v1/summary?x=1", `{"scope":"visible"}`)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, res.StatusCode)
	body, _ := io.ReadAll(res.Body)
	require.JSONEq(t, `{"ok":true}`, string(body))

	require.Len(t, s.headers, 1)
	got := s.headers[0]
	require.Equal(t, "bearer cf-token", got.Get("Authorization"))
	require.Equal(t, "application/json", got.Get("Content-Type"))
	require.Equal(t, "application/json", got.Get("Accept"))
	require.Empty(t, got.Values("Cookie"))
	require.Empty(t, got.Values("X-Xsrf-Token"))
	// Only the headers send sets, and those the HTTP client adds itself.
	for name := range got {
		require.Contains(t, []string{"Authorization", "Content-Type", "Accept",
			"Content-Length", "User-Agent", "Accept-Encoding"}, name)
	}
	require.Equal(t, []string{"/v1/summary?x=1"}, s.paths)
}

func TestSendRefreshesOnceOn401(t *testing.T) {
	s := newScanner(t, http.StatusUnauthorized, http.StatusOK)
	p := newProxy()
	res, err := sendTo(t, p, s.Server, http.MethodGet, "/v1/status?cf=x", "")
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, res.StatusCode)
	require.Equal(t, 1, p.refreshes)
	require.Equal(t, []string{"bearer cf-token", "bearer fresh-token"}, s.auth())

	// A second 401 is the scanner's answer: returned, not retried again.
	again := newScanner(t, http.StatusUnauthorized)
	p = newProxy()
	res, err = sendTo(t, p, again.Server, http.MethodGet, "/v1/status?cf=x", "")
	require.NoError(t, err)
	require.Equal(t, http.StatusUnauthorized, res.StatusCode)
	require.Equal(t, 1, p.refreshes)
	require.Equal(t, 2, again.requests())

	// An expired token is refreshed before the first call.
	first := newScanner(t, http.StatusOK)
	p = newProxy()
	p.token.TokenExpiry = time.Now().Add(-time.Minute).Unix()
	res, err = sendTo(t, p, first.Server, http.MethodGet, "/v1/status?cf=x", "")
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, res.StatusCode)
	require.Equal(t, 1, p.refreshes)
	require.Equal(t, []string{"bearer fresh-token"}, first.auth())
}

func TestSendDeadRefreshTokenReturns401(t *testing.T) {
	s := newScanner(t, http.StatusUnauthorized)
	s.body = `{"error":"invalid token"}`
	p := newProxy()
	p.refreshFails = true

	res, err := sendTo(t, p, s.Server, http.MethodGet, "/v1/status?cf=x", "")
	require.NoError(t, err)
	require.Equal(t, http.StatusUnauthorized, res.StatusCode)
	body, _ := io.ReadAll(res.Body)
	require.JSONEq(t, `{"error":"invalid token"}`, string(body), "the scanner's own answer")
	require.Equal(t, 1, p.refreshes)
	require.Equal(t, 1, s.requests())

	// Expired and not refreshable: the scanner answers the stale token, and
	// no second refresh is tried.
	stale := newScanner(t, http.StatusUnauthorized)
	p = newProxy()
	p.refreshFails = true
	p.token.TokenExpiry = time.Now().Add(-time.Minute).Unix()
	res, err = sendTo(t, p, stale.Server, http.MethodGet, "/v1/status?cf=x", "")
	require.NoError(t, err)
	require.Equal(t, http.StatusUnauthorized, res.StatusCode)
	require.Equal(t, 1, p.refreshes)
	require.Equal(t, 1, stale.requests())
}

func TestSendNoTokenIsNotConnected(t *testing.T) {
	s := newScanner(t, http.StatusOK)
	p := newProxy()
	p.token = api.TokenRecord{}

	res, err := sendTo(t, p, s.Server, http.MethodGet, "/v1/status?cf=x", "")
	require.ErrorIs(t, err, errNotConnected)
	require.Nil(t, res)
	require.Zero(t, s.requests(), "no request made")
}

// privateCAScanner is a scanner whose certificate is signed by a CA made
// for the test, and that CA's PEM.
func privateCAScanner(t *testing.T) (*scannerStub, string) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	caTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "test scanner CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageCertSign,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	require.NoError(t, err)
	caCert, err := x509.ParseCertificate(caDER)
	require.NoError(t, err)

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: "scanner"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	require.NoError(t, err)

	s := &scannerStub{statuses: []int{http.StatusOK}, body: `{"ok":true}`}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		s.headers = append(s.headers, r.Header.Clone())
		s.mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{leafDER}, PrivateKey: leafKey}}}
	s.StartTLS()
	t.Cleanup(s.Close)
	return s, string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}))
}

func TestSendTrustsScannerCA(t *testing.T) {
	s, ca := privateCAScanner(t)
	other := newScanner(t, http.StatusOK) // the default test certificate: another CA
	p := newProxy()
	v := &Vulnscan{portalProxy: p}
	call := func(ca string) (*http.Response, error) {
		rec := scannerRecord("s1", s.Server)
		rec.CACert = ca
		res, err := v.send(echoCtx(http.MethodGet, "/", ""), p.cf, *rec, "user-1",
			http.MethodGet, "/v1/status?cf=secret-query", nil, "")
		if res != nil {
			_ = res.Body.Close()
		}
		return res, err
	}

	res, err := call(ca)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, res.StatusCode)

	for _, wrong := range []string{"", caPEM(other.Server)} {
		_, err = call(wrong)
		require.Error(t, err, "a scanner is trusted only through its own CA")
		require.NotContains(t, err.Error(), "secret-query", "no URL query in errors")
		require.NotContains(t, err.Error(), "cf-token")
	}
	require.Equal(t, 1, s.requests())
}

// A skip flag on a record, however it got there, never turns off
// certificate verification: not in the health check, not in a call.
func TestSkipFlagNeverDisablesVerification(t *testing.T) {
	s := newScanner(t, http.StatusOK)
	v := &Vulnscan{portalProxy: newProxy()}

	_, _, err := v.Info(s.URL, true, "")
	require.Error(t, err)

	p := newProxy()
	rec := scannerRecord("s1", s.Server)
	rec.CACert = ""
	rec.SkipSSLValidation = true
	_, err = (&Vulnscan{portalProxy: p}).send(echoCtx(http.MethodGet, "/", ""), p.cf, *rec, "user-1",
		http.MethodGet, "/v1/status?cf=x", nil, "")
	require.Error(t, err)
	require.Zero(t, s.requests())
}

// A scanner record with a plain HTTP URL never gets a token: send refuses
// it before reading the viewer's token.
func TestSendRefusesPlainHTTPScanner(t *testing.T) {
	s := newPlainScanner(t, http.StatusOK)
	p := newProxy()
	u, _ := url.Parse(s.URL)
	rec := api.CNSIRecord{GUID: "s1", CNSIType: EndpointType, APIEndpoint: u}

	res, err := (&Vulnscan{portalProxy: p}).send(echoCtx(http.MethodGet, "/", ""), p.cf, rec, "user-1",
		http.MethodGet, "/v1/status?cf=x", nil, "")
	require.Error(t, err)
	require.Nil(t, res)
	require.NotErrorIs(t, err, errNotConnected)
	require.Contains(t, err.Error(), "https")
	require.NotContains(t, err.Error(), "cf-token")
	require.Zero(t, p.tokenReads, "the token is not read")
	require.Zero(t, s.requests(), "no request arrived")
}

// droppingScanner answers its first request and keeps the connection, as
// a server or a load balancer in front of one does. It reads each of the
// next drops requests and closes their connection without an answer, and
// answers the ones after those. bodies are those of every request read.
type droppingScanner struct {
	*scannerStub
	bodies []string
	conns  []string // the client's address of each request
}

func newDroppingScanner(t *testing.T, drops int) *droppingScanner {
	s := &droppingScanner{scannerStub: &scannerStub{}}
	s.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		n := len(s.headers)
		s.headers = append(s.headers, r.Header.Clone())
		s.paths = append(s.paths, r.URL.RequestURI())
		s.bodies = append(s.bodies, string(body))
		s.conns = append(s.conns, r.RemoteAddr)
		s.mu.Unlock()
		if n >= 1 && n <= drops {
			conn, _, err := http.NewResponseController(w).Hijack()
			if err == nil {
				_ = conn.Close()
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	s.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.StartTLS()
	t.Cleanup(s.Close)
	return s
}

// A kept connection can be closed by the other side just as a request
// goes out on it. Every scanner operation only reads, so the request is
// made once more on a new connection, whatever its method.
func TestSendRepeatsARequestLostOnAKeptConnection(t *testing.T) {
	for _, op := range []struct{ method, path, body string }{
		{http.MethodGet, "/v1/access?cf=x", ""},
		{http.MethodPost, "/v1/findings", `{"cf":"x"}`},
		{http.MethodPost, "/v1/summary", `{"cf":"x"}`},
		{http.MethodPost, "/v1/exports", `{"cf":"x"}`},
	} {
		t.Run(op.method+" "+op.path, func(t *testing.T) {
			s := newDroppingScanner(t, 1)
			a := browse(t, stratos(t, forwarder(newProxy(), s.Server)), op.method, op.path, op.body)
			require.Equal(t, http.StatusOK, a.status, a.body)
			require.JSONEq(t, `{"ok":true}`, a.body)

			require.Equal(t, []string{"/v1/status?cf=" + url.QueryEscape("https://api.sys.example.com"), op.path, op.path}, s.paths)
			require.Equal(t, s.conns[0], s.conns[1], "the request went out on the kept connection")
			require.NotEqual(t, s.conns[1], s.conns[2], "and again on a new one")
			require.Equal(t, []string{op.body, op.body}, s.bodies[1:], "the whole request again")
			for _, h := range s.headers {
				require.NotContains(t, h, "Idempotency-Key", "nothing of it reaches the scanner")
				require.NotContains(t, h, "X-Idempotency-Key")
			}
		})
	}
}

// A request lost on a new connection is not made again: the scanner is out
// of reach. Only one connection was kept here, so the request went out on
// that one and then on a new one.
func TestSendGivesUpOnARequestLostOnANewConnection(t *testing.T) {
	s := newDroppingScanner(t, 10)
	a := browse(t, stratos(t, forwarder(newProxy(), s.Server)), http.MethodPost, "/v1/findings", `{"cf":"x"}`)
	requireCoverage(t, a, http.StatusBadGateway, "unreachable")
	require.Equal(t, 3, s.requests(), "the probe, then the request on the kept connection and on a new one")
}
