package backup

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"

	"golang.org/x/crypto/pbkdf2"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/crypto"
	"github.com/labstack/echo/v5"
)

type cnsiTokenBackup struct {
	databaseConnectionPool *sql.DB
	encryptionKey          []byte
	userID                 string
	dbVersion              int64
	p                      api.PortalProxy
}

// ConnectionType - Determine what kind of connection details are stored for an endpoint
type ConnectionType string

const (
	BACKUP_CONNECTION_NONE    ConnectionType = "NONE"
	BACKUP_CONNECTION_CURRENT ConnectionType = "CURRENT"
	BACKUP_CONNECTION_ALL     ConnectionType = "ALL"
)

// BackupEndpointsState - For a given endpoint define what's backed up
type BackupEndpointsState struct {
	Endpoint bool           `json:"endpoint"`
	Connect  ConnectionType `json:"connect"`
}

// BackupRequest - Request from client to create a back up file
type BackupRequest struct {
	State    map[string]BackupEndpointsState `json:"state"`
	Password string                          `json:"password"`
}

// BackupContentPayload - Encrypted part of the backup
type BackupContentPayload struct {
	Endpoints []map[string]interface{}
	Tokens    []api.BackupTokenRecord
}

// BackupContent - Everything that's backed up and stored in a file client side
type BackupContent struct {
	Payload   []byte `json:"payload"`
	DBVersion int64  `json:"dbVersion"`
}

// RestoreRequest - Request from client to restore content from payload
type RestoreRequest struct {
	// Data - Content of backup file. This should be of type BackupContent
	Data            string `json:"data"`
	Password        string `json:"password"`
	IgnoreDbVersion bool   `json:"ignoreDbVersion"`
}

func (ctb *cnsiTokenBackup) BackupEndpoints(c *echo.Context) error {
	slog.Debug("BackupEndpoints")

	// Create the backup request struct from the body
	body, err := io.ReadAll(c.Request().Body)
	if err != nil {
		return api.NewHTTPShadowError(http.StatusBadRequest, "Invalid request body", "Invalid request body: %+v", err)
	}

	data := &BackupRequest{}
	if err = json.Unmarshal(body, data); err != nil {
		return api.NewHTTPShadowError(http.StatusBadRequest, "Invalid request body - could not parse JSON", "Invalid request body - could not parse JSON: %+v", err)
	}

	if len(data.State) == 0 {
		return api.NewHTTPError(http.StatusBadRequest, "Invalid request body - no endpoints to backup")
	}

	// Create backup
	response, err := ctb.createBackup(data)
	if err != nil {
		return err
	}

	// Send the response back to the client
	jsonString, err := json.Marshal(response)
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError, "Failed to serialize response", "Failed to serialize response: %+v", err)
	}

	c.Response().Header().Set("Content-Type", "application/json")
	_, err = c.Response().Write(jsonString)
	return err
}

func (ctb *cnsiTokenBackup) createBackup(data *BackupRequest) (*BackupContent, error) {
	slog.Debug("createBackup")
	allEndpoints, err := ctb.p.ListEndpoints()
	if err != nil {
		return nil, api.NewHTTPShadowError(http.StatusBadGateway, "Failed to fetch endpoints", "Failed to fetch endpoints: %+v", err)
	}

	// Fetch/Format required data
	endpoints := make([]map[string]interface{}, 0)
	tokens := make([]api.BackupTokenRecord, 0)

	for endpointID, endpoint := range data.State {

		if !endpoint.Endpoint {
			continue
		}

		for _, e := range allEndpoints {
			if endpointID == e.GUID {
				endpoints = append(endpoints, serializeEndpoint(e))
				break
			}
		}

		switch connectionType := endpoint.Connect; connectionType {
		case BACKUP_CONNECTION_ALL:
			if tokenRecords, ok := ctb.getCNSITokenRecordsBackup(endpointID); ok {
				tokens = append(tokens, tokenRecords...)
			} else {
				text := fmt.Sprintf("Failed to fetch tokens for endpoint %+v", endpointID)
				return nil, api.NewHTTPError(http.StatusBadGateway, text)
			}
		case BACKUP_CONNECTION_CURRENT:
			if tokenRecord, ok := ctb.p.GetCNSITokenRecordWithDisconnected(endpointID, ctb.userID); ok {
				var btr = api.BackupTokenRecord{
					TokenRecord:  tokenRecord,
					EndpointGUID: endpointID,
					TokenType:    "cnsi",
					UserGUID:     ctb.userID,
				}
				tokens = append(tokens, btr)
			} else {
				text := fmt.Sprintf("Request to back up connected user's (%+v) token for endpoint (%+v) failed.", endpointID, ctb.userID)
				return nil, api.NewHTTPError(http.StatusBadGateway, text)
			}
		}
	}

	// Create the payload, this will be encrypted
	payload := &BackupContentPayload{
		Endpoints: endpoints,
		Tokens:    tokens,
	}

	// Encrypt the entire payload
	encryptedPayload, err := encryptPayload(payload, data.Password)
	if err != nil {
		return nil, api.NewHTTPShadowError(http.StatusBadGateway, "Could not encrypt payload", "Could not encrypt payload: %+v", err)
	}

	// Add the db version to the response, this will allow client side up front validation
	response := &BackupContent{
		Payload:   encryptedPayload,
		DBVersion: ctb.dbVersion,
	}

	return response, nil
}

func (ctb *cnsiTokenBackup) getCNSITokenRecordsBackup(endpointID string) ([]api.BackupTokenRecord, bool) {
	slog.Debug("getCNSITokenRecordsBackup")
	tokenRepo, err := ctb.p.GetStoreFactory().TokenStore()
	if err != nil {
		return make([]api.BackupTokenRecord, 0), false
	}

	trs, err := tokenRepo.FindAllCNSITokenBackup(endpointID, ctb.encryptionKey)
	if err != nil {
		return make([]api.BackupTokenRecord, 0), false
	}

	return trs, true
}

func (ctb *cnsiTokenBackup) RestoreEndpoints(c *echo.Context) error {
	slog.Debug("RestoreEndpoints")

	// Create the restore request struct from the body
	body, err := io.ReadAll(c.Request().Body)
	if err != nil {
		return api.NewHTTPShadowError(http.StatusBadRequest, "Invalid request body", "Invalid request body: %+v", err)
	}

	data := &RestoreRequest{}
	if err = json.Unmarshal(body, data); err != nil {
		return api.NewHTTPShadowError(http.StatusBadRequest, "Invalid request body - could not parse JSON", "Invalid request body - could not parse JSON: %+v", err)
	}

	err = ctb.restoreBackup(data)
	if err != nil {
		return err
	}

	c.Response().WriteHeader(http.StatusOK)
	return nil
}

func (ctb *cnsiTokenBackup) restoreBackup(backup *RestoreRequest) error {
	slog.Debug("restoreBackup")

	data := &BackupContent{}
	if err := json.Unmarshal([]byte(backup.Data), data); err != nil {
		return api.NewHTTPShadowError(http.StatusBadRequest, "Invalid backup - could not parse JSON", "Invalid backup - could not parse JSON: %+v", err)
	}

	// Check that the db version of backup file matches the stratos db version
	if !backup.IgnoreDbVersion {
		if ctb.dbVersion != data.DBVersion {
			errorStr := fmt.Sprintf("Incompatible database versions. Expected %+v but got %+v", ctb.dbVersion, data.DBVersion)
			return api.NewHTTPError(http.StatusBadRequest, errorStr)
		}
	}

	// Get the actual, unencrypted set of endpoints and tokens
	payloadString, err := decryptPayload(data.Payload, backup.Password)
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError, "Failed to decrypt payload", "Failed to decrypt payload: %+v", err)
	}
	payload, err := parsePayload(*payloadString)
	if err != nil {
		return api.NewHTTPShadowError(http.StatusBadRequest, "Failed to parse payload. This could be due to an incorrect password", "Failed to decrypt payload, possible incorrect password: %+v", err)
	}

	// Insert/Update the endpoints and tokens
	cnsiRepo, err := ctb.p.GetStoreFactory().EndpointStore()
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError, "Failed to connect to db", "Failed to connect to db: %+v", err)
	}

	// Endpoint GUIDs name cache folders, so only well-formed ones are restored
	if !endpointGUIDsValid(payload.Endpoints) {
		return api.NewHTTPError(http.StatusBadRequest, "Invalid backup - an endpoint has an invalid GUID")
	}

	for _, endpoint := range payload.Endpoints {
		e := deSerializeEndpoint(endpoint)
		if err := cnsiRepo.SaveOrUpdate(e, ctb.encryptionKey); err != nil {
			return api.NewHTTPShadowError(http.StatusInternalServerError, "Failed to overwrite endpoints", "Failed to overwrite endpoint: %+v", e.Name)
		}
	}

	tokenRepo, err := ctb.p.GetStoreFactory().TokenStore()
	if err != nil {
		return api.NewHTTPShadowError(http.StatusInternalServerError, "Failed to connect to db", "Failed to connect to db: %+v", err)
	}

	for _, tr := range payload.Tokens {
		if err := tokenRepo.SaveCNSIToken(tr.EndpointGUID, tr.UserGUID, tr.TokenRecord, ctb.encryptionKey); err != nil {
			return api.NewHTTPShadowError(http.StatusInternalServerError, "Failed to overwrite token", "Failed to overwrite token: %+v", tr.TokenRecord.TokenGUID)
		}
	}

	return nil
}

// Work around the omission of the client secret when serialising the cnsi record
func serializeEndpoint(endpoint *api.CNSIRecord) map[string]interface{} {
	// Convert struct to generic map
	m, _ := json.Marshal(endpoint)
	var a interface{}
	_ = json.Unmarshal(m, &a)
	newEndpoint := a.(map[string]interface{})

	// Apply the correct client secret
	newEndpoint["client_secret"] = endpoint.ClientSecret

	return newEndpoint
}

// Work around the omission of the client secret when serialising the cnsi record
func deSerializeEndpoint(endpoint map[string]interface{}) api.CNSIRecord {
	// Convert struct to endpoint
	m, _ := json.Marshal(endpoint)
	var cnsi api.CNSIRecord
	_ = json.Unmarshal(m, &cnsi)

	// Apply the correct client secret
	cnsi.ClientSecret = fmt.Sprintf("%v", endpoint["client_secret"])
	return cnsi
}

// Key-derivation parameters for password-protected backups. Backups made
// before the PBKDF2 format carry no magic prefix and decrypt via the legacy
// single-round SHA256 path below.
//
// V2 (PBKDF2 key, AES-CFB) carries no integrity check and is read-only now.
// V3 (PBKDF2 key, AES-GCM) authenticates the payload: a changed byte or a
// wrong password is reported as an error.
var (
	backupKDFMagic = []byte("STRATOS-BACKUP-V2:")
	backupGCMMagic = []byte("STRATOS-BACKUP-V3:")
)

const (
	backupKDFSaltLen    = 16
	backupKDFIterations = 600000 // OWASP recommendation for PBKDF2-HMAC-SHA256
)

func encryptPayload(payload *BackupContentPayload, password string) ([]byte, error) {
	salt := make([]byte, backupKDFSaltLen)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return nil, fmt.Errorf("Could not generate salt: %+v", err)
	}
	secret := pbkdf2.Key([]byte(password), salt, backupKDFIterations, 32, sha256.New)

	// Create the text that will be encrypted
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("Could not marshal payload: %+v", err)
	}

	aead, err := newBackupAEAD(secret)
	if err != nil {
		return nil, fmt.Errorf("Could not encrypt payload: %+v", err)
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("Could not generate nonce: %+v", err)
	}

	// magic + salt + nonce + sealed payload; the magic and salt are
	// authenticated along with the payload
	header := append(append([]byte{}, backupGCMMagic...), salt...)
	out := append(header, nonce...)
	return aead.Seal(out, nonce, payloadBytes, header), nil
}

func newBackupAEAD(secret []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(secret)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func decryptPayload(payloadEncrypted []byte, password string) (*string, error) {
	var secret []byte
	if bytes.HasPrefix(payloadEncrypted, backupGCMMagic) {
		headerLen := len(backupGCMMagic) + backupKDFSaltLen
		if len(payloadEncrypted) < headerLen {
			return nil, fmt.Errorf("Failed to decrypt payload: truncated backup")
		}
		header := payloadEncrypted[:headerLen]
		secret = pbkdf2.Key([]byte(password), header[len(backupGCMMagic):], backupKDFIterations, 32, sha256.New)
		aead, err := newBackupAEAD(secret)
		if err != nil {
			return nil, fmt.Errorf("Failed to decrypt payload: %+v", err)
		}
		rest := payloadEncrypted[headerLen:]
		if len(rest) < aead.NonceSize() {
			return nil, fmt.Errorf("Failed to decrypt payload: truncated backup")
		}
		plain, err := aead.Open(nil, rest[:aead.NonceSize()], rest[aead.NonceSize():], header)
		if err != nil {
			return nil, fmt.Errorf("Failed to decrypt payload: wrong password or the backup was changed")
		}
		text := string(plain)
		return &text, nil
	}
	if bytes.HasPrefix(payloadEncrypted, backupKDFMagic) {
		rest := payloadEncrypted[len(backupKDFMagic):]
		if len(rest) < backupKDFSaltLen {
			return nil, fmt.Errorf("Failed to decrypt payload: truncated backup")
		}
		secret = pbkdf2.Key([]byte(password), rest[:backupKDFSaltLen], backupKDFIterations, 32, sha256.New)
		payloadEncrypted = rest[backupKDFSaltLen:]
	} else {
		// Legacy backup from before the PBKDF2 format
		var err error
		secret, err = createHash(password)
		if err != nil {
			slog.Warn("could not create the legacy backup hash", "error", err)
			return nil, fmt.Errorf("Could not create hash")
		}
	}

	payloadUnencrypted, err := crypto.DecryptToken(secret, payloadEncrypted)
	if err != nil {
		return nil, fmt.Errorf("Failed to decrypt payload: %+v", err)
	}

	return &payloadUnencrypted, nil
}

// createHash - legacy key derivation, kept so pre-PBKDF2 backups can still be
// restored
func createHash(password string) ([]byte, error) {
	// Create a hash long enough to ensure with use AES-256
	hasher := sha256.New()
	if _, err := hasher.Write([]byte(password)); err != nil {
		return nil, fmt.Errorf("Failed to write password to hash")
	}
	return hasher.Sum(nil), nil
}

// untaggedToken is api.TokenRecord as older backups hold it, Stratos 4.x among
// them: its fields had no JSON names then, so they were written as AuthToken,
// not auth_token.
type untaggedToken struct {
	TokenGUID      string
	AuthToken      string
	RefreshToken   string
	TokenExpiry    int64
	Disconnected   bool
	AuthType       string
	Metadata       string
	SystemShared   bool
	LinkedGUID     string
	Certificate    string
	CertificateKey string
	Enabled        bool
}

func parsePayload(text string) (*BackupContentPayload, error) {
	payload := &BackupContentPayload{}
	if err := json.Unmarshal([]byte(text), payload); err != nil {
		return nil, err
	}
	var older struct {
		Tokens []struct{ TokenRecord untaggedToken }
	}
	if err := json.Unmarshal([]byte(text), &older); err != nil {
		return nil, err
	}
	for i, token := range older.Tokens {
		if token.TokenRecord.AuthToken != "" {
			payload.Tokens[i].TokenRecord = api.TokenRecord(token.TokenRecord)
		}
	}
	return payload, nil
}

// endpointGUID matches the IDs endpoints have had: a UUID, or the URL-safe
// base64 hash that Stratos 4.x made and upgraded installs still use. It allows
// no dots or slashes, because the ID names a cache folder.
var endpointGUID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,36}$`)

// endpointGUIDsValid is true when every endpoint has a well-formed GUID
func endpointGUIDsValid(endpoints []map[string]interface{}) bool {
	for _, endpoint := range endpoints {
		if guid, _ := endpoint["guid"].(string); !endpointGUID.MatchString(guid) {
			return false
		}
	}
	return true
}
