package cfapppush

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/labstack/echo/v5"
	yaml "go.yaml.in/yaml/v4"
)

// Success
const (
	DATA MessageType = iota + 20000
	MANIFEST
	CLOSE_SUCCESS
	APP_GUID_NOTIFY
)

// Close - error cases
const (
	CLOSE_PUSH_ERROR MessageType = iota + 40000
	CLOSE_NO_MANIFEST
	CLOSE_INVALID_MANIFEST
	CLOSE_FAILED_CLONE
	CLOSE_FAILED_NO_BRANCH
	CLOSE_FAILURE
	CLOSE_NO_SESSION
	CLOSE_NO_CNSI
	CLOSE_NO_CNSI_USERTOKEN
	CLOSE_ACK
)

// Events
const (
	EVENT_CLONED MessageType = iota + 10000
	EVENT_FETCHED_MANIFEST
	EVENT_PUSH_STARTED
	EVENT_PUSH_COMPLETED
)

// Source exchange messages
const (
	SOURCE_REQUIRED MessageType = iota + 30000
	SOURCE_GITSCM
	SOURCE_FOLDER
	SOURCE_FILE
	SOURCE_FILE_DATA
	SOURCE_FILE_ACK
	SOURCE_GITURL
	SOURCE_WAIT_ACK
	SOURCE_DOCKER_IMG
)

// Application Overrides messages
const (
	OVERRIDES_REQUIRED MessageType = iota + 50000
	OVERRIDES_SUPPLIED
)

const (
	SCM_TYPE_GITHUB = "github"
	SCM_TYPE_GITLAB = "gitlab"
)

const (
	stratosProjectKey = "STRATOS_PROJECT"
)

func (cfAppPush *CFAppPush) deploy(echoContext *echo.Context) error {

	cnsiGUID := echoContext.Param("cnsiGuid")
	orgGUID := echoContext.Param("orgGuid")
	spaceGUID := echoContext.Param("spaceGuid")
	spaceName := echoContext.QueryParam("space")
	orgName := echoContext.QueryParam("org")

	// App ID is this is a redeploy
	appID := echoContext.QueryParam("app")
	userGUID := echoContext.Get("user_id").(string)

	slog.Debug("cf push: upgrading the deploy request to a web socket",
		"endpoint", cnsiGUID, "org", orgGUID, "space", spaceGUID, "user", userGUID)
	// No pong check: this handler goes long periods without a pending read
	// (the push phase), during which pongs are never processed
	clientWebSocket, err := api.UpgradeToWebSocketNoPongCheck(echoContext)
	if err != nil {
		slog.Error("cf push: upgrading the deploy request to a web socket failed",
			"endpoint", cnsiGUID, "error", err)
		return err
	}
	slog.Debug("cf push: upgraded the deploy request to a web socket", "endpoint", cnsiGUID)
	// The file/folder upload protocol sends each file as one whole binary
	// message, so the limit must be at least the largest single file.
	limits := loadUploadLimits(cfAppPush.portalProxy.Env())
	clientWebSocket.SetReadLimit(limits.MaxMessageBytes)
	readCtx := echoContext.Request().Context()
	defer func() { _ = clientWebSocket.CloseNow() }()

	// We use a simple protocol to get the source to use for cf push and any cf push cli overrides

	// Ask for source first, then overrides - to support the case that local file/folder source is uploaded first before overrides are avialable

	// Send a message to the client to say that we are awaiting source details
	sendEvent(clientWebSocket, SOURCE_REQUIRED)

	// Wait for a message from the client
	slog.Debug("cf push: waiting for the source information from the client")

	msg := SocketMessage{}
	if err := wsjson.Read(readCtx, clientWebSocket, &msg); err != nil {
		slog.Error("cf push: could not read the source message from the client", "error", err)
		return err
	}

	// The payload is not logged: an SCM source carries the repository access
	// token, and a debug log is not the place for it
	slog.Debug("cf push: received the source information", "sourceType", msg.Type)

	// Temporary folder for the application source
	tempDir, err := os.MkdirTemp("", "cf-push-")
	if err != nil {
		slog.Error("cf push: could not create the temporary directory for the application source", "error", err)
		return err
	}

	defer func() { _ = os.RemoveAll(tempDir) }()

	var appDir string
	var stratosProject StratosProject

	// Get the source, depending on the source type
	switch msg.Type {
	case SOURCE_GITSCM:
		stratosProject, appDir, err = cfAppPush.getGitSCMSource(clientWebSocket, tempDir, msg, userGUID, limits.GitTimeout, limits.GitMaxRedirects)
	case SOURCE_FOLDER:
		stratosProject, appDir, err = getFolderSource(readCtx, clientWebSocket, tempDir, msg, limits)
	case SOURCE_GITURL:
		stratosProject, appDir, err = getGitURLSource(clientWebSocket, tempDir, msg, gitCloneSchemes(cfAppPush.portalProxy.GetConfig().GitCloneSchemes), limits.GitTimeout, limits.GitMaxRedirects)
	case SOURCE_DOCKER_IMG:
		stratosProject, appDir, err = getDockerURLSource(clientWebSocket, tempDir, msg)
	default:
		err = errors.New("unsupported source type; don't know how to get the source for the application")
	}

	if err != nil {
		slog.Error("cf push: failed to fetch the application source", "sourceType", msg.Type, "error", err)
		// Tell the client the deploy is over — git getters send their own close
		// events, but the file/folder path otherwise fails silently
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
		return err
	}

	// Send a message to the client to say that we are awaiting application overrides
	sendEvent(clientWebSocket, OVERRIDES_REQUIRED)

	// Wait for a message from the client
	slog.Debug("cf push: waiting for the application overrides from the client")

	msgOverrides := SocketMessage{}
	if err := wsjson.Read(readCtx, clientWebSocket, &msgOverrides); err != nil {
		slog.Error("cf push: could not read the application overrides message from the client", "error", err)
		return err
	}

	if msgOverrides.Type != OVERRIDES_SUPPLIED {
		slog.Error("cf push: expected an application deploy override message", "type", msgOverrides.Type)
		return errors.New("expected app deploy override message but received another type")
	}

	slog.Debug("cf push: received the application overrides", "overrides", msgOverrides.Message)
	overrides := CFPushAppOverrides{}
	if err = json.Unmarshal([]byte(msgOverrides.Message), &overrides); err != nil {
		slog.Error("cf push: could not unmarshal the application overrides", "error", err)
		return err
	}

	stratosProject.DeployOverrides = overrides

	// Source fetched - read manifest
	manifest, manifestFile, err := fetchManifest(appDir, overrides.Name, stratosProject, clientWebSocket)
	if err != nil {
		slog.Warn("cf push: failed to find the manifest file", "appDir", appDir, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
		return err
	}

	sendEvent(clientWebSocket, EVENT_FETCHED_MANIFEST)

	err = sendManifest(manifest, clientWebSocket)
	if err != nil {
		slog.Warn("cf push: failed to read or send the manifest", "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
		return err
	}

	socketWriter := &SocketWriter{
		clientWebSocket: clientWebSocket,
	}
	pushConfig, err := cfAppPush.getConfigData(echoContext, cnsiGUID, orgGUID, spaceGUID, spaceName, orgName, clientWebSocket)
	if err != nil {
		slog.Warn("cf push: failed to initialise the push configuration", "endpoint", cnsiGUID, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
		return err
	}

	// Send App ID now if we have it (redeploy)
	if len(appID) > 0 {
		cfAppPush.SendEvent(clientWebSocket, APP_GUID_NOTIFY, appID)
	}

	dialTimeout := cfAppPush.portalProxy.Env().String("CF_DIAL_TIMEOUT", "")
	pushConfig.OutputWriter = socketWriter
	pushConfig.DialTimeout = dialTimeout

	// Convert any host/domain route override into a `routes:` entry in the
	// manifest before the push reads it. cf v8 push takes a specific route
	// only from the manifest (there is no host/domain flag), so this is the
	// only point at which the wizard's Route fields can take effect.
	if err = applyRouteOverride(manifestFile, overrides); err != nil {
		slog.Warn("cf push: failed to apply the route override",
			"manifest", manifestFile, "host", overrides.Host, "domain", overrides.Domain, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
		return err
	}

	// Initialise Push Command
	cfPush := Constructor(pushConfig, cfAppPush.portalProxy)

	err = cfPush.Init(appDir, manifestFile, overrides)
	if err != nil {
		slog.Warn("cf push: failed to parse the manifest and overrides",
			"manifest", manifestFile, "appDir", appDir, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
		return err
	}

	sendEvent(clientWebSocket, EVENT_PUSH_STARTED)

	err = cfPush.Run(cfAppPush, clientWebSocket)
	if err != nil {
		slog.Warn("cf push: the push failed",
			"endpoint", cnsiGUID, "org", orgGUID, "space", spaceGUID, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_PUSH_ERROR)
		return err
	}

	slog.Debug("cf push: telling the front end the push completed", "endpoint", cnsiGUID, "space", spaceGUID)
	sendEvent(clientWebSocket, EVENT_PUSH_COMPLETED)

	// For a new app the GUID isn't known until the push has created it, so
	// (unlike the redeploy path above, which notifies up-front) resolve it now
	// by name in the target space and notify the client — otherwise the UI's
	// applicationGuid$ stays null and "Go to App Summary" never enables.
	// Best-effort: a lookup failure must not fail the deploy.
	if len(appID) == 0 {
		if guid := cfAppPush.resolvePushedAppGUID(cnsiGUID, userGUID, spaceGUID, overrides, manifest); guid != "" {
			cfAppPush.SendEvent(clientWebSocket, APP_GUID_NOTIFY, guid)
		}
	}

	sendEvent(clientWebSocket, CLOSE_SUCCESS)

	slog.Debug("cf push: waiting for the close acknowledgement from the client")

	ackCtx, ackCancel := context.WithTimeout(readCtx, 30*time.Second)
	defer ackCancel()

	// Wait for the client to acknowledge the close - timeout ?
	if err := wsjson.Read(ackCtx, clientWebSocket, &msg); err != nil {
		slog.Error("cf push: could not read the close acknowledgement from the client", "error", err)
		return nil
	}

	if msg.Type != CLOSE_ACK {
		slog.Error("cf push: expected a close acknowledgement from the client", "type", msg.Type)
	} else {
		slog.Debug("cf push: got the close acknowledgement from the client")
	}

	// Close the web socket
	_ = clientWebSocket.Close(websocket.StatusNormalClosure, "")

	return nil
}

// safeUploadJoin joins a client-supplied folder or file name onto base,
// rejecting names that would escape base via traversal or an absolute path.
// Mirrors the archive-entry guard in unarchive.go for the upload path.
func safeUploadJoin(base, name string) (string, error) {
	name = filepath.FromSlash(name)
	if !filepath.IsLocal(name) {
		return "", errors.New("upload path escapes the upload directory")
	}
	return filepath.Join(base, name), nil
}

func getFolderSource(parentCtx context.Context, clientWebSocket *websocket.Conn, tempDir string, msg SocketMessage, limits uploadLimits) (StratosProject, string, error) {
	// The whole upload, including waits for the client's acknowledgements,
	// has a deadline so a stalled client cannot hold the push open.
	readCtx, cancel := context.WithTimeout(parentCtx, limits.Timeout)
	defer cancel()

	// The msg data is JSON for the Folder info
	info := FolderSourceInfo{
		WaitAfterUpload: false,
	}

	if err := json.Unmarshal([]byte(msg.Message), &info); err != nil {
		return StratosProject{}, tempDir, err
	}

	if info.Files < 0 || int64(info.Files) > limits.MaxFiles || int64(len(info.Folders)) > limits.MaxFiles {
		return StratosProject{}, tempDir, fmt.Errorf("too many files to push (limit %d)", limits.MaxFiles)
	}
	budget := &byteBudget{left: limits.MaxBytes}

	// Create all of the folders
	for _, folder := range info.Folders {
		path, err := safeUploadJoin(tempDir, folder)
		if err != nil {
			return StratosProject{}, tempDir, err
		}
		if err := os.Mkdir(path, 0700); err != nil {
			return StratosProject{}, tempDir, errors.New("failed to create folder")
		}
	}

	var transfers = info.Files
	var lastFilePath string
	for transfers > 0 {
		slog.Debug("cf push: waiting for a file", "remaining", transfers)

		// Send an ACK to ask the client to start sending us files
		sendEvent(clientWebSocket, SOURCE_FILE_ACK)

		// We should get a SOURCE_FILE message next
		msg := SocketMessage{}
		if err := wsjson.Read(readCtx, clientWebSocket, &msg); err != nil {
			slog.Error("cf push: could not read the file message from the client",
				"remaining", transfers, "error", err)
			return StratosProject{}, tempDir, err
		}

		// Expecting a file
		if msg.Type != SOURCE_FILE {
			return StratosProject{}, tempDir, errors.New("unexpected web socket message type")
		}

		slog.Debug("cf push: transferring a file", "file", msg.Message, "remaining", transfers)

		// Now expecting a binary message
		messageType, p, err := clientWebSocket.Read(readCtx)

		if err != nil {
			return StratosProject{}, tempDir, err
		}

		if messageType != websocket.MessageBinary {
			return StratosProject{}, tempDir, errors.New("expecting binary file data")
		}

		if !budget.take(int64(len(p))) {
			return StratosProject{}, tempDir, errUploadTooLarge
		}

		// Write the file
		path, joinErr := safeUploadJoin(tempDir, msg.Message)
		if joinErr != nil {
			return StratosProject{}, tempDir, joinErr
		}
		err = os.WriteFile(path, p, 0644)
		if err != nil {
			return StratosProject{}, tempDir, err
		}

		lastFilePath = path
		transfers--

		// Acknowledge last file transfer
		if transfers == 0 {
			sendEvent(clientWebSocket, SOURCE_FILE_ACK)
		}
	}

	// Check to see if we received only 1 file and check if that was an archive file
	if info.Files == 1 {
		slog.Debug("cf push: checking whether the single uploaded file is an archive", "file", lastFilePath)

		// Overwrite generic 'filefolder' type
		info.SourceType = "archive"

		slog.Debug("cf push: unpacking the archive", "file", lastFilePath)
		unpackPath := filepath.Join(tempDir, "application")
		err := os.Mkdir(unpackPath, 0700)
		if err != nil {
			return StratosProject{}, tempDir, err
		}

		err = unarchive(lastFilePath, unpackPath, limits)
		if err != nil {
			return StratosProject{}, tempDir, err
		}

		// Just check to see if we actually unpacked into a root folder
		contents, err := os.ReadDir(unpackPath)
		if err != nil {
			return StratosProject{}, tempDir, err
		}

		if len(contents) == 1 && contents[0].IsDir() {
			unpackPath = filepath.Join(unpackPath, contents[0].Name())
		}

		// Archive done
		tempDir = unpackPath
	}

	// The client (v2) can request only source upload and for deploy to wait until it sends a message
	if info.WaitAfterUpload {
		msg := SocketMessage{}
		if err := wsjson.Read(readCtx, clientWebSocket, &msg); err != nil {
			slog.Error("cf push: could not read the deploy start acknowledgement from the client", "error", err)
			return StratosProject{}, tempDir, err
		}

		if msg.Type != SOURCE_WAIT_ACK {
			return StratosProject{}, tempDir, errors.New("expecting ACK message to begin deployment")
		}
	}

	// All done!

	// Return a string that can be added to the manifest as an application env var to trace where the source originated
	info.Timestamp = time.Now().Unix()
	info.Folders = nil
	stratosProject := StratosProject{
		DeploySource: info,
	}

	return stratosProject, tempDir, nil
}

func (cfAppPush *CFAppPush) getGitSCMSource(clientWebSocket *websocket.Conn, tempDir string, msg SocketMessage, userGUID string, gitTimeout time.Duration, maxRedirects int64) (StratosProject, string, error) {
	var (
		err error
	)

	// The msg data is JSON for the GitSCM info
	info := GitSCMSourceInfo{}
	if err = json.Unmarshal([]byte(msg.Message), &info); err != nil {
		return StratosProject{}, tempDir, err
	}

	loggerURL := info.URL
	cloneURL := info.URL
	skipSSL := false

	// Apply credentials associated with the endpoint
	if len(info.EndpointGUID) != 0 {
		parsedURL, err := url.Parse(info.URL)
		if err != nil {
			return StratosProject{}, tempDir, errors.New("failed to parse SCM URL")
		}

		cnsiRecord, err := cfAppPush.portalProxy.GetCNSIRecord(info.EndpointGUID)
		if err != nil {
			return StratosProject{}, tempDir, errors.New("failed to find endpoint with guid " + info.EndpointGUID)
		}

		if cnsiRecord.APIEndpoint == nil || !credentialsMayBeSentTo(parsedURL, cnsiRecord.APIEndpoint.Hostname()) {
			return StratosProject{}, tempDir, errors.New("the repository URL is not on the host of the selected endpoint")
		}

		skipSSL = cnsiRecord.SkipSSLValidation

		tokenRecord, isTokenFound := cfAppPush.portalProxy.GetCNSITokenRecord(info.EndpointGUID, userGUID)
		if isTokenFound {
			authTokenDecodedBytes, err := base64.StdEncoding.DecodeString(tokenRecord.AuthToken)
			if err != nil {
				return StratosProject{}, tempDir, errors.New("failed to decode auth token")
			}

			var (
				username string
				password string
			)

			switch info.SCM {
			case SCM_TYPE_GITHUB:
				// GitHub API uses token auth: username and password are stored in the token information
				username = tokenRecord.RefreshToken
				password = string(authTokenDecodedBytes)
			case SCM_TYPE_GITLAB:
				// GitLab API uses token auth: username and password are stored in the token information
				username = tokenRecord.RefreshToken
				password = string(authTokenDecodedBytes)
			default:
				return StratosProject{}, tempDir, fmt.Errorf("unknown SCM type '%s'", info.SCM)
			}

			if len(username) == 0 {
				return StratosProject{}, tempDir, errors.New("username is empty")
			}

			// mask the credentials for the logs and env var
			parsedURL.User = url.UserPassword("REDACTED", "REDACTED")
			loggerURL = parsedURL.String()

			// apply the correct credentials
			parsedURL.User = url.UserPassword(username, password)
			cloneURL = parsedURL.String()
		}
	}

	slog.Debug("cf push: SCM source",
		"scm", info.SCM, "project", info.Project, "branch", info.Branch, "url", loggerURL)
	cloneDetails := CloneDetails{
		AllowedSchemes: gitCloneSchemes(cfAppPush.portalProxy.GetConfig().GitCloneSchemes),
		Url:            cloneURL,
		LoggerUrl:      loggerURL,
		Branch:         info.Branch,
		Commit:         info.CommitHash,
		SkipSSL:        skipSSL,
		AccessToken:    info.AccessToken,
		MaxRedirects:   maxRedirects,
	}
	info.CommitHash, err = cloneRepository(cloneDetails, clientWebSocket, tempDir, gitTimeout)
	if err != nil {
		return StratosProject{}, tempDir, err
	}

	sendEvent(clientWebSocket, EVENT_CLONED)

	// Return a string that can be added to the manifest as an application env var to trace where the source originated
	info.Timestamp = time.Now().Unix()
	// The access token was needed to clone; it is not recorded in the app env.
	stratosProject := StratosProject{
		DeploySource: withoutAccessToken(info),
	}

	return stratosProject, tempDir, nil
}

func getGitURLSource(clientWebSocket *websocket.Conn, tempDir string, msg SocketMessage, allowedSchemes []string, gitTimeout time.Duration, maxRedirects int64) (StratosProject, string, error) {

	var (
		err error
	)

	// The msg data is JSON for the GitHub info
	info := GitUrlSourceInfo{}

	if err = json.Unmarshal([]byte(msg.Message), &info); err != nil {
		return StratosProject{}, tempDir, err
	}

	slog.Debug("cf push: git URL source", "url", info.Url, "branch", info.Branch)
	cloneDetails := CloneDetails{
		AllowedSchemes: allowedSchemes,
		Url:            info.Url,
		Branch:         info.Branch,
		Commit:         info.CommitHash,
		MaxRedirects:   maxRedirects,
	}
	info.CommitHash, err = cloneRepository(cloneDetails, clientWebSocket, tempDir, gitTimeout)
	if err != nil {
		return StratosProject{}, tempDir, err
	}

	sendEvent(clientWebSocket, EVENT_CLONED)

	// Return a string that can be added to the manifest as an application env var to trace where the source originated
	info.Timestamp = time.Now().Unix()
	stratosProject := StratosProject{
		DeploySource: info,
	}

	return stratosProject, tempDir, nil
}

func getDockerURLSource(clientWebSocket *websocket.Conn, tempDir string, msg SocketMessage) (StratosProject, string, error) {

	var (
		err error
	)

	// The msg data is JSON for the docker info
	info := DockerImageSourceInfo{}

	if err = json.Unmarshal([]byte(msg.Message), &info); err != nil {
		return StratosProject{}, tempDir, err
	}

	slog.Debug("cf push: docker image source", "image", info.DockerImage, "username", info.DockerUsername)

	// Create a manifest using the application name. This sets up the environment as if it were a git clone
	if _, err = writeMinimalManifest(tempDir, info.ApplicationName); err != nil {
		return StratosProject{}, tempDir, err
	}

	sendEvent(clientWebSocket, EVENT_CLONED)

	// Return a string that can be added to the manifest as an application env var to trace where the source originated
	info.Timestamp = time.Now().Unix()
	stratosProject := StratosProject{
		DeploySource: info,
	}

	return stratosProject, tempDir, nil
}

func getMarshalledSocketMessage(data string, messageType MessageType) ([]byte, error) {

	messageStruct := SocketMessage{
		Message:   string(data),
		Timestamp: time.Now().Unix(),
		Type:      messageType,
	}
	marshalledJSON, err := json.Marshal(messageStruct)
	return marshalledJSON, err
}

func (cfAppPush *CFAppPush) getConfigData(echoContext *echo.Context, cnsiGUID string, orgGUID string, spaceGUID string, spaceName string, orgName string, clientWebSocket *websocket.Conn) (*CFPushAppConfig, error) {

	cnsiRecord, err := cfAppPush.portalProxy.GetCNSIRecord(cnsiGUID)
	if err != nil {
		slog.Warn("cf push: failed to retrieve the endpoint record", "endpoint", cnsiGUID, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_NO_CNSI)
		return nil, err
	}

	userID, err := cfAppPush.portalProxy.GetSessionStringValue(echoContext, "user_id")

	if err != nil {
		slog.Warn("cf push: failed to retrieve the session user", "endpoint", cnsiGUID, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_NO_SESSION)
		return nil, err
	}

	token, found := cfAppPush.portalProxy.GetCNSITokenRecord(cnsiGUID, userID)
	if !found {
		// err is nil on this path, so the failure message has to carry its own
		// error rather than the one left over from the lookups above
		tokenErr := errors.New("failed to find token record")
		slog.Warn("cf push: failed to retrieve the token record for the endpoint user",
			"endpoint", cnsiGUID, "user", userID)
		sendErrorMessage(clientWebSocket, tokenErr, CLOSE_NO_CNSI_USERTOKEN)
		return nil, tokenErr
	}

	config := &CFPushAppConfig{
		AuthorizationEndpoint:  cnsiRecord.AuthorizationEndpoint,
		CFClient:               cnsiRecord.ClientId,
		CFClientSecret:         cnsiRecord.ClientSecret,
		APIEndpointURL:         cnsiRecord.APIEndpoint.String(),
		DopplerLoggingEndpoint: cnsiRecord.DopplerLoggingEndpoint,
		SkipSSLValidation:      cnsiRecord.SkipSSLValidation,
		CACert:                 cnsiRecord.CACert,
		AuthToken:              token.AuthToken,
		OrgGUID:                orgGUID,
		OrgName:                orgName,
		SpaceGUID:              spaceGUID,
		SpaceName:              spaceName,
		EndpointID:             cnsiGUID,
		UserID:                 userID,
	}

	return config, nil
}

func cloneRepository(cloneDetails CloneDetails, clientWebSocket *websocket.Conn, tempDir string, gitTimeout time.Duration) (string, error) {

	if len(cloneDetails.Branch) == 0 {
		err := errors.New("no branch supplied")
		slog.Info("cf push: cannot clone the repository, no branch was supplied", "url", cloneDetails.LoggerUrl)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILED_NO_BRANCH)
		return "", err
	}

	if err := validateCloneURL(cloneDetails.Url, cloneDetails.AllowedSchemes); err != nil {
		slog.Info("cf push: refusing to clone the repository", "url", cloneDetails.LoggerUrl, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILED_CLONE)
		return "", err
	}

	opts := []vcsOptions{withAllowedProtocols(cloneDetails.AllowedSchemes), withTimeout(gitTimeout)}
	if len(cloneDetails.AccessToken) > 0 {
		opts = append(opts, withAccessToken(cloneDetails.AccessToken))
	}
	vcsGit := GetVCS(opts...)

	// Follow redirects of the repository URL ourselves, checking each host,
	// then clone the address they lead to.
	cloneURL, resolve, err := followCloneRedirects(cloneDetails.Url, cloneDetails.AllowedSchemes,
		cloneDetails.SkipSSL, cloneDetails.MaxRedirects, len(cloneDetails.AccessToken) > 0)
	if err != nil {
		slog.Info("cf push: refusing to clone the repository", "url", cloneDetails.LoggerUrl, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILED_CLONE)
		return "", err
	}

	err = vcsGit.Create(cloneDetails.SkipSSL, tempDir, cloneURL, cloneDetails.Branch, resolve)
	if err != nil {
		slog.Info("cf push: failed to clone the repository",
			"url", cloneDetails.LoggerUrl, "branch", cloneDetails.Branch, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_FAILED_CLONE)
		return "", err
	}

	return getCommit(cloneDetails, clientWebSocket, tempDir, vcsGit)

}

func getCommit(cloneDetails CloneDetails, clientWebSocket *websocket.Conn, tempDir string, vcsGit *vcsCmd) (string, error) {

	if cloneDetails.Commit != "" {
		slog.Debug("cf push: checking out the commit", "commit", cloneDetails.Commit)
		err := vcsGit.ResetBranchToCommit(tempDir, cloneDetails.Commit)
		if err != nil {
			slog.Info("cf push: failed to check out the commit", "commit", cloneDetails.Commit, "error", err)
			sendErrorMessage(clientWebSocket, err, CLOSE_FAILED_CLONE)
			return "", err
		}
		return cloneDetails.Commit, nil
	}

	head, err := vcsGit.Head(tempDir)
	if err != nil {
		slog.Info("cf push: unable to fetch HEAD in the cloned branch",
			"url", cloneDetails.LoggerUrl, "branch", cloneDetails.Branch, "error", err)
		return "", err
	}
	return strings.TrimSpace(head), nil

}

// isRegularFile reports whether filename is a regular file. A symbolic link
// does not count: a cloned repository can hold links with any target, and the
// manifest is read and rewritten in place.
func isRegularFile(filename string) bool {
	info, err := os.Lstat(filename)
	if err != nil {
		// Not just IsNotExist: any other stat error (permission denied,
		// ENOTDIR) leaves info nil and panics below.
		return false
	}
	return info.Mode().IsRegular()
}

var errNoManifest = errors.New("no manifest.yml or manifest.yaml was found and no application name was given")

// writeMinimalManifest writes a manifest.yml naming a single application into
// dir and returns its path.
func writeMinimalManifest(dir, appName string) (string, error) {
	manifest := Applications{
		Applications: []RawManifestApplication{{Name: appName}},
	}
	marshalledYaml, err := yaml.Dump(manifest)
	if err != nil {
		return "", err
	}
	manifestPath := filepath.Join(dir, "manifest.yml")
	// Remove whatever is there (a link is removed, not followed) and create the
	// file exclusively so the write cannot land on a link's target.
	if err := os.Remove(manifestPath); err != nil && !os.IsNotExist(err) {
		slog.Warn("cf push: failed to replace the manifest path", "path", manifestPath, "error", err)
		return "", err
	}
	if err := writeNewFile(manifestPath, marshalledYaml); err != nil {
		slog.Warn("cf push: failed to write the generated manifest", "path", manifestPath, "error", err)
		return "", err
	}
	return manifestPath, nil
}

// withoutAccessToken returns a copy of info with the access token blanked.
func withoutAccessToken(info GitSCMSourceInfo) GitSCMSourceInfo {
	info.AccessToken = ""
	return info
}

// writeNewFile creates path, failing if it already exists, and writes data.
func writeNewFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close() // the write error is the one to report
		return err
	}
	return f.Close()
}

// locateManifest finds manifest.yml or manifest.yaml in the root of the app.
// Like `cf push <name>`, a missing manifest is not an error when an app name
// was given: a minimal manifest is generated from the name instead, so the
// source metadata and route override still have a manifest to go into.
func locateManifest(repoPath, appName string) (string, bool, error) {
	for _, name := range []string{"manifest.yml", "manifest.yaml"} {
		if manifestPath := filepath.Join(repoPath, name); isRegularFile(manifestPath) {
			return manifestPath, false, nil
		}
	}
	if strings.TrimSpace(appName) == "" {
		return "", false, errNoManifest
	}
	manifestPath, err := writeMinimalManifest(repoPath, appName)
	return manifestPath, err == nil, err
}

func fetchManifest(repoPath string, appName string, stratosProject StratosProject, clientWebSocket *websocket.Conn) (Applications, string, error) {

	var manifest Applications

	manifestPath, generated, err := locateManifest(repoPath, appName)
	if err != nil {
		slog.Warn("cf push: no manifest to deploy with", "path", repoPath, "error", err)
		closeType := CLOSE_FAILURE
		if errors.Is(err, errNoManifest) {
			closeType = CLOSE_NO_MANIFEST
		}
		sendErrorMessage(clientWebSocket, err, closeType)
		return manifest, manifestPath, err
	}
	if generated {
		slog.Info("cf push: no manifest found, deploying with a generated one", "path", manifestPath)
		warning, _ := getMarshalledSocketMessage("Warning: no manifest.yml or manifest.yaml was found, deploying with the settings from the wizard\n", DATA)
		if err := api.WriteText(clientWebSocket, warning); err != nil {
			slog.Warn("cf push: failed to write the no-manifest warning to the web socket", "error", err)
		}
	}

	// Read the manifest
	data, err := os.ReadFile(manifestPath)
	if err != nil {
		slog.Warn("cf push: failed to read the manifest", "path", manifestPath, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_NO_MANIFEST)
		return manifest, manifestPath, err
	}

	err = yaml.Load(data, &manifest)
	if err != nil {
		slog.Warn("cf push: failed to unmarshal the manifest", "path", manifestPath, "error", err)
		sendErrorMessage(clientWebSocket, err, CLOSE_INVALID_MANIFEST)
		return manifest, manifestPath, err
	}

	marshalledJSON, _ := json.Marshal(stratosProject)
	envVarMetaData := string(marshalledJSON)

	// If we have metadata to indicate the source origin, add it to the manifest
	if len(envVarMetaData) > 0 {
		for i, app := range manifest.Applications {
			if len(app.EnvironmentVariables) == 0 {
				app.EnvironmentVariables = make(map[string]string)
			}
			app.EnvironmentVariables[stratosProjectKey] = envVarMetaData
			manifest.Applications[i] = app
		}

		marshalledYaml, err := addManifestEnvVar(data, manifest, stratosProjectKey, envVarMetaData)
		if err != nil {
			slog.Warn("cf push: failed to marshal the annotated manifest", "path", manifestPath, "error", err)
			sendErrorMessage(clientWebSocket, err, CLOSE_FAILURE)
			return manifest, manifestPath, err
		}
		// A write failure here only loses the source-origin env var, so the push
		// carries on - but it used to be dropped silently
		if err := os.WriteFile(manifestPath, marshalledYaml, 0600); err != nil {
			slog.Warn("cf push: failed to write the annotated manifest, the source origin will not be recorded",
				"path", manifestPath, "error", err)
		}
	}

	return manifest, manifestPath, nil
}

// addManifestEnvVar sets env[key] on every application in the manifest
// document data and leaves the rest of it as written: Applications models only
// some manifest fields, so writing the struct back would drop the others. An
// application without an env block of its own gets one built from apps, which
// already holds key and any env it inherits through a YAML merge key.
func addManifestEnvVar(data []byte, apps Applications, key, value string) ([]byte, error) {
	var doc yaml.Node
	if err := yaml.Load(data, &doc); err != nil {
		return nil, err
	}
	if len(doc.Content) == 0 {
		return data, nil
	}
	seq := mappingValue(doc.Content[0], "applications")
	if seq == nil || seq.Kind != yaml.SequenceNode {
		return data, nil
	}
	for i, app := range seq.Content {
		if app.Kind != yaml.MappingNode || i >= len(apps.Applications) {
			continue
		}
		env := mappingValue(app, "env")
		if env != nil && env.Kind == yaml.MappingNode {
			if v := mappingValue(env, key); v != nil {
				*v = yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: value}
			} else {
				env.Content = append(env.Content,
					&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key},
					&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: value})
			}
			continue
		}
		built := &yaml.Node{}
		if err := built.Encode(apps.Applications[i].EnvironmentVariables); err != nil {
			return nil, err
		}
		if env != nil {
			*env = *built
		} else {
			app.Content = append(app.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "env"}, built)
		}
	}
	return yaml.Dump(&doc)
}

// mappingValue returns the value node for key in mapping m, or nil.
func mappingValue(m *yaml.Node, key string) *yaml.Node {
	if m.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			return m.Content[i+1]
		}
	}
	return nil
}

func (sw *SocketWriter) Write(data []byte) (int, error) {

	defer func() {
		if r := recover(); r != nil {
			fmt.Println("WebSocket write recovered from panic", r)
		}
	}()

	message, _ := getMarshalledSocketMessage(string(data), DATA)

	err := api.WriteText(sw.clientWebSocket, message)
	if err != nil {
		slog.Warn("cf push: failed to write the push output to the web socket", "bytes", len(data), "error", err)
		return 0, err
	}
	return len(data), nil
}

func sendManifest(manifest Applications, clientWebSocket *websocket.Conn) error {

	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	manifestJSON := string(manifestBytes)
	message, _ := getMarshalledSocketMessage(manifestJSON, MANIFEST)

	return api.WriteText(clientWebSocket, message)
}

func sendErrorMessage(clientWebSocket *websocket.Conn, err error, errorType MessageType) {
	closingMessage, _ := getMarshalledSocketMessage(fmt.Sprintf("Failed due to %s!", err), errorType)
	// The write failure and the failure being reported are two different
	// errors, so the write error does not shadow err - both go in the log line
	if writeErr := api.WriteText(clientWebSocket, closingMessage); writeErr != nil {
		slog.Warn("cf push: failed to write the error message to the web socket",
			"errorType", errorType, "reportedError", err, "error", writeErr)
	}
}

func sendEvent(clientWebSocket *websocket.Conn, event MessageType) {
	msg, _ := getMarshalledSocketMessage("", event)
	if err := api.WriteText(clientWebSocket, msg); err != nil {
		slog.Warn("cf push: failed to write the event to the web socket", "event", event, "error", err)
	}
}

// SendEvent sends a message over the web socket
func (cfAppPush *CFAppPush) SendEvent(clientWebSocket *websocket.Conn, event MessageType, data string) {
	msg, _ := getMarshalledSocketMessage(data, event)
	if err := api.WriteText(clientWebSocket, msg); err != nil {
		slog.Warn("cf push: failed to write the event message to the web socket", "event", event, "error", err)
	}
}

// resolvePushedAppGUID looks up the GUID of a just-pushed (new) app by its name
// within the target space. The push name is the override name if supplied,
// otherwise the manifest's app name. Returns "" on any failure — the caller
// treats this as best-effort and must not fail the deploy over it.
func (cfAppPush *CFAppPush) resolvePushedAppGUID(cnsiGUID, userGUID, spaceGUID string, overrides CFPushAppOverrides, manifest Applications) string {
	appName := overrides.Name
	if appName == "" && len(manifest.Applications) > 0 {
		appName = manifest.Applications[0].Name
	}
	if appName == "" || spaceGUID == "" {
		slog.Warn("cf push: cannot resolve the pushed app GUID, the app name or the space GUID is missing",
			"app", appName, "space", spaceGUID)
		return ""
	}

	requestURL := fmt.Sprintf("/v3/apps?names=%s&space_guids=%s", url.QueryEscape(appName), url.QueryEscape(spaceGUID))
	res, err := cfAppPush.portalProxy.DoProxySingleRequest(cnsiGUID, userGUID, "GET", requestURL, nil, nil)
	if err != nil {
		slog.Warn("cf push: the app lookup for the pushed app failed",
			"app", appName, "space", spaceGUID, "endpoint", cnsiGUID, "error", err)
		return ""
	}
	// Split from the error above: a non-200 leaves err nil, so it used to be
	// reported as an error of "<nil>" with the status thrown away
	if res == nil || res.StatusCode != http.StatusOK {
		status := 0
		if res != nil {
			status = res.StatusCode
		}
		slog.Warn("cf push: the app lookup for the pushed app returned an unexpected response",
			"app", appName, "space", spaceGUID, "endpoint", cnsiGUID, "status", status)
		return ""
	}

	var list struct {
		Resources []struct {
			GUID string `json:"guid"`
		} `json:"resources"`
	}
	if err := json.Unmarshal(res.Response, &list); err != nil {
		slog.Warn("cf push: could not parse the app lookup response for the pushed app",
			"app", appName, "space", spaceGUID, "error", err)
		return ""
	}
	if len(list.Resources) == 0 {
		slog.Warn("cf push: could not find the pushed app in the space to notify its GUID",
			"app", appName, "space", spaceGUID)
		return ""
	}
	return list.Resources[0].GUID
}
