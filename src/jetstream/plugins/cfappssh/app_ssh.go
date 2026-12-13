package cfappssh

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/coder/websocket"
	"github.com/labstack/echo/v5"
	"golang.org/x/crypto/ssh"
)

// See: https://docs.cloudfoundry.org/devguide/deploy-apps/ssh-apps.html

const (
	md5FingerprintLength          = 47 // inclusive of space between bytes
	base64Sha256FingerprintLength = 43
)

// KeyCode - JSON object that is passed from the front-end to notify of a key press or a term resize
type KeyCode struct {
	Key  string `json:"key"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

func (cfAppSsh *CFAppSSH) appSSH(c *echo.Context) error {
	// Need to get info for the endpoint
	// Get the CNSI and app IDs from route parameters
	cnsiGUID := c.Param("cnsiGuid")
	userGUID := c.Get("user_id").(string)

	var p = cfAppSsh.portalProxy

	// Extract the Doppler endpoint from the CNSI record
	cnsiRecord, err := p.GetCNSIRecord(cnsiGUID)
	if err != nil {
		return sendSSHError("Could not get endpoint information")
	}

	// Make the info call to the SSH endpoint info
	// Currently this is not cached, so we must get it each time
	apiEndpoint := cnsiRecord.APIEndpoint

	cfPlugin, err := p.GetEndpointTypeSpec("cf")
	if err != nil {
		return sendSSHError("Can not get Cloud Foundry endpoint plugin")
	}

	_, info, err := cfPlugin.Info(apiEndpoint.String(), cnsiRecord.SkipSSLValidation, cnsiRecord.CACert)
	if err != nil {
		return sendSSHError("[cfPlugin.Info] Can not get Cloud Foundry info: %s", err.Error())
	}
	slog.Debug("CF info", "info", info)

	endpointInfo, ok := info.(api.EndpointInfo)
	if !ok {
		return sendSSHError("[Info] Invalid Cloud Foundry EndpointInfo structure")
	}

	cfInfo := endpointInfo.V2Info

	appGUID := c.Param("appGuid")
	appInstance := c.Param("appInstance")

	host, _, err := net.SplitHostPort(cfInfo.AppSSHEndpoint)
	if err != nil {
		host = cfInfo.AppSSHEndpoint
	}

	// Need to get SSH Code
	// Refresh token first - makes sure it will be valid when we make the request to get the code
	refreshedTokenRec, err := p.RefreshOAuthToken(cnsiRecord.SkipSSLValidation, cnsiRecord.GUID, userGUID, cnsiRecord.ClientId, cnsiRecord.ClientSecret, cnsiRecord.TokenEndpoint)
	if err != nil {
		return sendSSHError("Couldn't get refresh token for CNSI with GUID %s", cnsiRecord.GUID)
	}

	// CF SSH proxy requires the process GUID, not the app GUID. When an app is first
	// created they are identical, but they diverge if the process is ever recreated
	// (e.g. via cf scale with a disk change). Fetch the actual web process GUID so
	// SSH works regardless of how long the app has been running.
	processGUID, err := getWebProcessGUID(apiEndpoint.String(), appGUID, refreshedTokenRec.AuthToken, cnsiRecord.SkipSSLValidation)
	if err != nil {
		slog.Warn("could not get the web process GUID, falling back to the app GUID", "app", appGUID, "error", err)
		processGUID = appGUID
	}

	// Build the Username
	// cf:PROCESS-GUID/APP-INSTANCE-INDEX@SSH-ENDPOINT
	username := fmt.Sprintf("cf:%s/%s@%s", processGUID, appInstance, host)

	code, err := getSSHCode(cnsiRecord.TokenEndpoint, cfInfo.AppSSHOauthCLient, refreshedTokenRec.AuthToken, cnsiRecord.SkipSSLValidation)
	if err != nil {
		return sendSSHError("Couldn't get SSH Code: %s", err)
	}

	sshConfig := &ssh.ClientConfig{
		User: username,
		Auth: []ssh.AuthMethod{
			ssh.Password(code),
		},
		HostKeyCallback: sshHostKeyChecker(cfInfo.AppSSHHostKeyFingerprint),
	}

	connection, err := ssh.Dial("tcp", cfInfo.AppSSHEndpoint, sshConfig)
	if err != nil {
		return fmt.Errorf("Failed to dial: %s", err)
	}

	session, err := connection.NewSession()
	if err != nil {
		return fmt.Errorf("Failed to create session: %s", err)
	}

	defer func() { _ = connection.Close() }()

	// Upgrade the web socket
	ws, err := api.UpgradeToWebSocket(c)
	if err != nil {
		return err
	}
	defer func() { _ = ws.CloseNow() }()

	// A pasted block of text arrives as a single KeyCode message, so the
	// limit is set well above a normal paste.
	ws.SetReadLimit(api.ControlMessageLimit(cfAppSsh.portalProxy.Env()))

	readCtx := c.Request().Context()

	modes := ssh.TerminalModes{
		ssh.TTY_OP_ISPEED: 14400, // input speed = 14.4kbaud
		ssh.TTY_OP_OSPEED: 14400, // output speed = 14.4kbaud
	}

	// NB: rows, cols
	if err := session.RequestPty("xterm", 84, 80, modes); err != nil {
		_ = session.Close()
		return fmt.Errorf("request for pseudo terminal failed: %s", err)
	}

	stdin, err := session.StdinPipe()
	if err != nil {
		return fmt.Errorf("Unable to setup stdin for session: %v", err)
	}

	stdout, err := session.StdoutPipe()
	if err != nil {
		return fmt.Errorf("Unable to setup stdout for session: %v", err)
	}

	defer func() { _ = session.Close() }()

	stdoutDone := make(chan struct{})
	go pumpStdout(ws, stdout, stdoutDone)
	go func() {
		if err := session.Shell(); err != nil {
			slog.Error("App SSH failed to start the shell", "error", err)
		}
	}()

	// Read the input from the web socket and pipe it to the SSH client
	for {
		_, r, err := ws.Read(readCtx)
		if err != nil {
			slog.Error("error reading a message from the web socket", "error", err)
			return err
		}

		res := KeyCode{}
		if err := json.Unmarshal(r, &res); err != nil {
			slog.Warn("App SSH: could not parse a message from the web socket", "error", err)
			continue
		}

		if res.Cols == 0 {
			if _, err := stdin.Write([]byte(res.Key)); err != nil {
				slog.Error("App SSH: error writing to the session stdin", "error", err)
			}
		} else {
			// Terminal resize request
			if err := windowChange(session, res.Rows, res.Cols); err != nil {
				slog.Error("Can not resize the PTY", "rows", res.Rows, "cols", res.Cols, "error", err)
			}
		}
	}
}

func sendSSHError(format string, a ...interface{}) error {
	slog.Error("App SSH Error: " + fmt.Sprintf(format, a...))
	return echo.NewHTTPError(http.StatusInternalServerError, fmt.Sprintf(format, a...))
}

func sshHostKeyChecker(fingerprint string) ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		switch len(fingerprint) {
		case base64Sha256FingerprintLength:
			if fmt.Sprintf("SHA256:%s", fingerprint) == ssh.FingerprintSHA256(key) {
				return nil
			}
		case md5FingerprintLength:
			if fingerprint == ssh.FingerprintLegacyMD5(key) {
				return nil
			}
		default:
			return errors.New("Unsupported host key fingerprint format")
		}
		return errors.New("Host key fingerprint is incorrect")
	}
}

// RFC 4254 Section 6.7.
type windowChangeRequestMsg struct {
	Columns uint32
	Rows    uint32
	Width   uint32
	Height  uint32
}

// maxTerminalDimension caps rows and columns. Well beyond any real terminal,
// small enough that the pixel size below cannot overflow uint32.
const maxTerminalDimension = 10000

// windowDimensions clamps the browser-supplied row and column counts. They
// arrive as JSON over the websocket and are otherwise unvalidated, so a
// negative value would wrap when converted (-1 becomes 4294967295) and a large
// one would truncate once multiplied by the cell size.
func windowDimensions(h, w int) (uint32, uint32) {
	clamp := func(v int) uint32 {
		if v < 1 {
			return 1
		}
		if v > maxTerminalDimension {
			return maxTerminalDimension
		}
		return uint32(v)
	}
	return clamp(h), clamp(w)
}

func windowChange(s *ssh.Session, h, w int) error {
	rows, cols := windowDimensions(h, w)

	req := windowChangeRequestMsg{
		Columns: cols,
		Rows:    rows,
		Width:   cols * 8,
		Height:  rows * 8,
	}
	ok, err := s.SendRequest("window-change", true, ssh.Marshal(&req))
	if err == nil && !ok {
		err = errors.New("ssh: window-change failed")
	}
	return err
}

func pumpStdout(ws *websocket.Conn, r io.Reader, done chan struct{}) {
	buffer := make([]byte, 32768)
	for {
		len, err := r.Read(buffer)
		if err != nil {
			if err != io.EOF {
				slog.Error("App SSH encountered an error reading from stdout", "error", err)
			}
			_ = ws.CloseNow()
			break
		}

		bytes := fmt.Sprintf("% x\n", buffer[:len])
		if err := api.WriteText(ws, []byte(bytes)); err != nil {
			slog.Error("App SSH failed to write a message", "error", err)
			_ = ws.CloseNow()
			break
		}
	}
}

type v3ProcessesResponse struct {
	Resources []struct {
		GUID string `json:"guid"`
		Type string `json:"type"`
	} `json:"resources"`
}

func getWebProcessGUID(apiEndpoint, appGUID, token string, skipSSLValidation bool) (string, error) {
	processURL := fmt.Sprintf("%s/v3/apps/%s/processes?types=web", apiEndpoint, appGUID)
	req, err := http.NewRequest("GET", processURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Add("Authorization", "Bearer "+token)

	client := &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig:     &tls.Config{InsecureSkipVerify: skipSSLValidation},
			Proxy:               http.ProxyFromEnvironment,
			TLSHandshakeTimeout: 10 * time.Second,
		},
	}

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("failed to get processes: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("processes API returned status %d", resp.StatusCode)
	}

	var result v3ProcessesResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "", fmt.Errorf("failed to parse processes response: %v", err)
	}

	if len(result.Resources) == 0 {
		return "", fmt.Errorf("no web process found for app %s", appGUID)
	}

	return result.Resources[0].GUID, nil
}

// ErrPreventRedirect - Error to indicate a redirect - used to make a redirect that we want to prevent later
var ErrPreventRedirect = errors.New("prevent-redirect")

func getSSHCode(authorizeEndpoint, clientID, token string, skipSSLValidation bool) (string, error) {
	authorizeURL, err := url.Parse(authorizeEndpoint)
	if err != nil {
		return "", err
	}

	values := url.Values{}
	values.Set("response_type", "code")
	values.Set("grant_type", "authorization_code")
	values.Set("client_id", clientID)

	authorizeURL.Path += "/oauth/authorize"
	authorizeURL.RawQuery = values.Encode()

	authorizeReq, err := http.NewRequest("GET", authorizeURL.String(), nil)
	if err != nil {
		return "", err
	}

	authorizeReq.Header.Add("authorization", "Bearer "+token)

	httpClientWithoutRedirects := &http.Client{
		CheckRedirect: func(req *http.Request, _ []*http.Request) error {
			return ErrPreventRedirect
		},
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			DisableKeepAlives: true,
			TLSClientConfig: &tls.Config{
				InsecureSkipVerify: skipSSLValidation,
			},
			Proxy:               http.ProxyFromEnvironment,
			TLSHandshakeTimeout: 10 * time.Second,
		},
	}

	resp, err := httpClientWithoutRedirects.Do(authorizeReq)
	if resp != nil {
		// not logged: full response dump exposes the Location header, which carries the one-time SSH auth code
		// log.Infof("%+v", resp)
		slog.Info("Authorization response (headers and location not logged)", "status", resp.Status)
	}
	if err == nil {
		return "", errors.New("Authorization server did not redirect with one time code")
	}

	if netErr, ok := err.(*url.Error); !ok || netErr.Err != ErrPreventRedirect {
		return "", errors.New("Error requesting one time code from server")
	}

	loc, err := resp.Location()
	if err != nil {
		return "", errors.New("Error getting the redirected location")
	}

	codes := loc.Query()["code"]
	if len(codes) != 1 {
		return "", errors.New("Unable to acquire one time code from authorization response")
	}

	return codes[0], nil
}
