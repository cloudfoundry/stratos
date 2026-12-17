package main

import (
	"cmp"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/labstack/echo/v5"

	"github.com/google/uuid"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/config"
	"github.com/cloudfoundry/stratos/src/jetstream/plugins/userfavorites/userfavoritesendpoints"
)

const dbReferenceError = "unable to establish a database reference: '%v'"

func isSSLRelatedError(err error) (bool, string) {
	var urlError *url.Error
	if errors.As(err, &urlError) {
		var (
			certInvalidError      x509.CertificateInvalidError
			unknownAuthorityError x509.UnknownAuthorityError
			hostnameError         x509.HostnameError
		)
		if errors.As(urlError.Err, &unknownAuthorityError) {
			return true, unknownAuthorityError.Error()
		}
		if errors.As(urlError.Err, &hostnameError) {
			return true, hostnameError.Error()
		}
		if errors.As(urlError.Err, &certInvalidError) {
			return true, certInvalidError.Error()
		}
	}
	return false, ""
}

// endpointClient picks the client an endpoint logs in with. No Client ID means
// the console's own client. So does the console's Client ID without a secret:
// the secret is never shown, so a copied or browser-filled ID arrives without
// one, and storing it so makes every connect fail with "Bad credentials".
//
// The console's secret is only ever copied onto an endpoint by a Stratos
// administrator: an endpoint administrator chooses the endpoint's address
// and must not be able to receive it.
func endpointClient(id, secret, consoleID, consoleSecret string, isAdmin bool) (string, string) {
	if !isAdmin && consoleSecret != "" {
		return id, secret
	}
	if id == "" || (id == consoleID && secret == "") {
		return consoleID, consoleSecret
	}
	return id, secret
}

// endpointCreatorIsAdmin reports whether the user is a Stratos administrator.
// When user endpoints are disabled only administrators reach the endpoint
// routes, and an empty user is the anonymous (auto-registration) admin.
func (p *portalProxy) endpointCreatorIsAdmin(userID string) (bool, error) {
	if p.GetConfig().UserEndpointsEnabled == config.UserEndpointsConfigEnum.Disabled || len(userID) == 0 {
		return true, nil
	}
	currentCreator, err := p.StratosAuthService.GetUser(userID)
	if err != nil {
		return false, api.NewHTTPShadowError(
			http.StatusInternalServerError,
			"Failed to get user information",
			"Failed to get user information: %v", err)
	}
	return currentCreator.Admin, nil
}

// clientForCreator applies endpointClient for the given creator. The creator
// is only looked up when the console has a secret to protect.
func (p *portalProxy) clientForCreator(userID, id, secret string) (string, string, error) {
	cfg := p.GetConfig()
	isAdmin := true
	if cfg.CFClientSecret != "" {
		var err error
		if isAdmin, err = p.endpointCreatorIsAdmin(userID); err != nil {
			return "", "", err
		}
	}
	clientID, clientSecret := endpointClient(id, secret, cfg.CFClient, cfg.CFClientSecret, isAdmin)
	return clientID, clientSecret, nil
}

func (p *portalProxy) RegisterEndpoint(c *echo.Context, fetchInfo api.InfoFunc) error {
	slog.Debug("registerEndpoint")

	params := new(api.RegisterEndpointParams)
	err := api.BindOnce(params, c)
	if err != nil {
		return err
	}

	skipSSLValidation, err := strconv.ParseBool(params.SkipSSLValidation)
	if err != nil {
		slog.Error("failed to parse the skip_ssl_validation value", "value", skipSSLValidation, "error", err)
		// default to false
		skipSSLValidation = false
	}

	ssoAllowed, err := strconv.ParseBool(params.SSOAllowed)
	if err != nil {
		// default to false
		ssoAllowed = false
	}

	subType := params.SubType

	createSystemEndpoint, err := strconv.ParseBool(params.CreateSystemEndpoint)
	if err != nil {
		// default to true
		createSystemEndpoint = true
	}

	userID, err := p.GetSessionStringValue(c, "user_id")
	if err != nil {
		return api.NewHTTPShadowError(
			http.StatusInternalServerError,
			"Failed to get session user",
			"Failed to get session user: %v", err)
	}

	caCert := params.CACert

	cnsiClientId, cnsiClientSecret, err := p.clientForCreator(userID, params.CNSIClientID, params.CNSIClientSecret)
	if err != nil {
		return err
	}

	newCNSI, err := p.DoRegisterEndpoint(params.CNSIName, params.APIEndpoint, skipSSLValidation, cnsiClientId, cnsiClientSecret, userID, ssoAllowed, subType, createSystemEndpoint, caCert, fetchInfo)
	if err != nil {
		return err
	}

	return c.JSON(http.StatusCreated, newCNSI)
}

func (p *portalProxy) DoRegisterEndpoint(cnsiName string, apiEndpoint string, skipSSLValidation bool, clientId string, clientSecret string, userId string, ssoAllowed bool, subType string, createSystemEndpoint bool, caCert string, fetchInfo api.InfoFunc) (api.CNSIRecord, error) {
	slog.Debug("DoRegisterEndpoint", "name", cnsiName, "apiEndpoint", apiEndpoint)

	if len(cnsiName) == 0 || len(apiEndpoint) == 0 {
		return api.CNSIRecord{}, api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Needs CNSI Name and API Endpoint",
			"CNSI Name or Endpoint were not provided when trying to register an CF Cluster")
	}

	apiEndpoint = strings.TrimRight(apiEndpoint, "/")

	// Remove trailing slash, if there is one
	apiEndpointURL, err := url.Parse(apiEndpoint)
	if err != nil {
		return api.CNSIRecord{}, api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Failed to get API Endpoint",
			"Failed to get API Endpoint: %v", err)
	}

	isAdmin, err := p.endpointCreatorIsAdmin(userId)
	if err != nil {
		return api.CNSIRecord{}, err
	}

	// Only a Stratos administrator may register an endpoint on this host's
	// own or link-local addresses.
	if !isAdmin {
		check := p.endpointAddressCheck
		if check == nil {
			check = checkEndpointAddress
		}
		if err := check(apiEndpoint); err != nil {
			slog.Warn("refusing to register an endpoint address", "endpoint", apiEndpoint, "error", err)
			return api.CNSIRecord{}, api.NewHTTPShadowError(
				http.StatusBadRequest,
				"This endpoint address cannot be registered by this user",
				"Refused endpoint address for a user who is not an administrator: %v", err)
		}
	}

	// Multiple registrations of the same URL are permitted — each gets a
	// unique GUID. The Register step and the endpoint pages tell the user
	// when an address is shared.
	guid := uuid.New().String()

	newCNSI, _, err := fetchInfo(apiEndpoint, skipSSLValidation, caCert)
	if err != nil {
		if ok, detail := isSSLRelatedError(err); ok {
			return api.CNSIRecord{}, api.NewHTTPShadowError(
				http.StatusForbidden,
				"SSL error - "+detail,
				"There is a problem with the server Certificate - %s",
				detail)
		}
		return api.CNSIRecord{}, api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Failed to validate endpoint",
			"Failed to validate endpoint: %v",
			err)
	}

	newCNSI.Name = cnsiName
	newCNSI.APIEndpoint = apiEndpointURL
	newCNSI.SkipSSLValidation = skipSSLValidation
	newCNSI.ClientId = clientId
	newCNSI.ClientSecret = clientSecret
	newCNSI.SSOAllowed = ssoAllowed
	newCNSI.SubType = subType
	newCNSI.CACert = caCert

	if p.GetConfig().UserEndpointsEnabled != config.UserEndpointsConfigEnum.Disabled && (!isAdmin || !createSystemEndpoint) {
		newCNSI.Creator = userId
	}

	err = p.setCNSIRecord(guid, newCNSI)

	// set the guid on the object so it's returned in the response
	newCNSI.GUID = guid

	// Notify plugins if they support the notification interface
	for _, plugin := range p.Plugins {
		if notifier, ok := plugin.(api.EndpointNotificationPlugin); ok {
			notifier.OnEndpointNotification(api.EndpointRegisterAction, &newCNSI)
		}
	}

	return newCNSI, err
}

// unregisterCluster godoc
// @Summary Unregister endpoint
// @Description
// @Tags admin
// @Accept	x-www-form-urlencoded
// @Produce	json
// @Param id path string true "Endpoint GUID"
// @Success 200
// @Failure 400 {object} api.ErrorResponseBody "Error response"
// @Failure 401 {object} api.ErrorResponseBody "Error response"
// @Security ApiKeyAuth
// @Router /endpoints/{id} [delete]
// TODO (wchrisjohnson) We need do this as a TRANSACTION, vs a set of single calls
func (p *portalProxy) unregisterCluster(c *echo.Context) error {
	cnsiGUID := c.Param("id")
	slog.Debug("unregisterCluster", "endpoint", cnsiGUID)

	if len(cnsiGUID) == 0 {
		return api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Missing target endpoint",
			"Need CNSI GUID passed as form param")
	}

	return p.doUnregisterCluster(cnsiGUID)
}

func (p *portalProxy) UnregisterEndpoint(guid string) error {
	return p.doUnregisterCluster(guid)
}

func (p *portalProxy) doUnregisterCluster(cnsiGUID string) error {
	slog.Debug("doUnregisterCluster", "endpoint", cnsiGUID)

	if err := p.unsetCNSIRecord(cnsiGUID); err != nil {
		return err
	}

	if err := p.unsetCNSITokenRecords(cnsiGUID); err != nil {
		slog.Warn("unable to remove the tokens for the unregistered endpoint", "endpoint", cnsiGUID, "error", err)
	}

	ufe := userfavoritesendpoints.Constructor(p, cnsiGUID)
	if err := ufe.RemoveFavorites(); err != nil {
		slog.Warn("unable to remove the favorites for the unregistered endpoint", "endpoint", cnsiGUID, "error", err)
	}

	return nil
}

func (p *portalProxy) buildCNSIList(c *echo.Context) ([]*api.CNSIRecord, error) {
	slog.Debug("buildCNSIList")

	if p.GetConfig().UserEndpointsEnabled != config.UserEndpointsConfigEnum.Disabled {
		userID, err := p.GetSessionValue(c, "user_id")
		if err != nil {
			return nil, err
		}

		u, err := p.StratosAuthService.GetUser(userID.(string))
		if err != nil {
			return nil, err
		}

		if u.Admin {
			return p.ListEndpoints()
		}

		if p.GetConfig().UserEndpointsEnabled != config.UserEndpointsConfigEnum.AdminOnly {
			// The user's own endpoints come first. One of them hides a system
			// endpoint of the same type at the same address (endpointURLKey,
			// as connect and login compare); endpoints of other types can
			// share a URL (Metrics at a Cloud Foundry API address).
			unfilteredList, err := p.ListAdminEndpoints(userID.(string))
			if err != nil {
				return unfilteredList, err
			}

			filteredList := []*api.CNSIRecord{}

			for _, endpoint := range unfilteredList {
				hidden := false
				if len(endpoint.Creator) == 0 {
					for _, own := range filteredList {
						if len(own.Creator) != 0 && own.CNSIType == endpoint.CNSIType &&
							endpointURLKey(own.APIEndpoint) == endpointURLKey(endpoint.APIEndpoint) {
							hidden = true
							break
						}
					}
				}
				if !hidden {
					filteredList = append(filteredList, endpoint)
				}
			}

			return filteredList, err
		}
	}
	return p.ListAdminEndpoints("")
}

// ListVisibleEndpoints lists the endpoints that the request's user can see,
// the same set that the endpoints list returns.
func (p *portalProxy) ListVisibleEndpoints(c *echo.Context) ([]*api.CNSIRecord, error) {
	return p.buildCNSIList(c)
}

func (p *portalProxy) ListEndpoints() ([]*api.CNSIRecord, error) {
	slog.Debug("ListEndpoints")
	var cnsiList []*api.CNSIRecord
	var err error

	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		return cnsiList, fmt.Errorf("listRegisteredCNSIs: %s", err)
	}

	cnsiList, err = cnsiRepo.List(p.Config.EncryptionKeyInBytes)
	if err != nil {
		return cnsiList, err
	}

	return cnsiList, nil
}

// ListAdminEndpoints - return a CNSI list with endpoints created by the current user and all admins
func (p *portalProxy) ListAdminEndpoints(userID string) ([]*api.CNSIRecord, error) {
	slog.Debug("ListAdminEndpoints", "user", userID)
	// Initialise cnsiList to ensure empty struct (marshals to null) is not returned
	cnsiList := []*api.CNSIRecord{}
	var userList []string
	var err error

	userList = append(userList, userID)
	if len(userID) != 0 {
		userList = append(userList, "")
	}

	//get a cnsi list from every admin found and given userID
	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		return cnsiList, fmt.Errorf("listRegisteredCNSIs: %s", err)
	}

	for _, id := range userList {
		creatorList, err := cnsiRepo.ListByCreator(id, p.Config.EncryptionKeyInBytes)
		if err != nil {
			return creatorList, err
		}
		cnsiList = append(cnsiList, creatorList...)
	}
	return cnsiList, nil
}

var repeatedSlashes = regexp.MustCompile(`/{2,}`)

var defaultPorts = map[string]string{"https": "443", "http": "80"}

// endpointURLKey is what two endpoint addresses are compared by: scheme
// and host in lower case, no default port, no repeated or trailing slash,
// no query or fragment. Stored and displayed addresses keep their form.
// The frontend's endpointUrlKey applies the same rules.
func endpointURLKey(u *url.URL) string {
	scheme := strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Hostname())
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port := u.Port(); port != "" && port != defaultPorts[scheme] {
		host += ":" + port
	}
	if u.User != nil {
		host = u.User.String() + "@" + host
	}
	path := strings.TrimRight(repeatedSlashes.ReplaceAllString(u.Path, "/"), "/")
	return scheme + "://" + host + path
}

// listCNSIByAPIEndpoint returns every endpoint at the same address as the
// given URL, compared by endpointURLKey.
func (p *portalProxy) listCNSIByAPIEndpoint(apiEndpoint string) ([]*api.CNSIRecord, error) {
	slog.Debug("listCNSIByAPIEndpoint", "apiEndpoint", apiEndpoint)

	cnsiList := []*api.CNSIRecord{}
	target, err := url.Parse(apiEndpoint)
	if err != nil {
		return cnsiList, fmt.Errorf("listCNSIByAPIEndpoint: %s", err)
	}
	key := endpointURLKey(target)

	// A console has tens of endpoints at most, so the whole list is read and
	// filtered here: SQL cannot apply the key the same way on every database.
	all, err := p.ListEndpoints()
	if err != nil {
		return cnsiList, err
	}

	for _, cnsi := range all {
		if cnsi.APIEndpoint == nil || endpointURLKey(cnsi.APIEndpoint) != key {
			continue
		}
		// Ensure that trailing slash is removed from the API Endpoint
		cnsi.APIEndpoint.Path = strings.TrimRight(cnsi.APIEndpoint.Path, "/")
		cnsiList = append(cnsiList, cnsi)
	}

	return cnsiList, nil
}

// listCNSIs godoc
// @Summary List endpoints
// @Description
// @Accept	x-www-form-urlencoded
// @Produce	json
// @Success 200 {array}  api.CNSIRecord "List of endpoints"
// @Failure 400 {object} api.ErrorResponseBody "Error response"
// @Failure 401 {object} api.ErrorResponseBody "Error response"
// @Security ApiKeyAuth
// @Router /endpoints [get]
func (p *portalProxy) listCNSIs(c *echo.Context) error {
	slog.Debug("listCNSIs")
	cnsiList, err := p.buildCNSIList(c)
	if err != nil {
		return api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Failed to retrieve list of CNSIs",
			"Failed to retrieve list of CNSIs: %v", err,
		)
	}

	jsonString, err := marshalCNSIlist(cnsiList)
	if err != nil {
		return err
	}

	c.Response().Header().Set("Content-Type", "application/json")
	_, err = c.Response().Write(jsonString)
	return err
}

func marshalCNSIlist(cnsiList []*api.CNSIRecord) ([]byte, error) {
	slog.Debug("marshalCNSIlist")
	jsonString, err := json.Marshal(cnsiList)
	if err != nil {
		return nil, api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Failed to retrieve list of CNSIs",
			"Failed to retrieve list of CNSIs: %v", err,
		)
	}
	return jsonString, nil
}

func (p *portalProxy) UpdateEndpointMetadata(guid string, metadata string) error {
	slog.Debug("UpdateEndpointMetadata", "endpoint", guid)

	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	err = cnsiRepo.UpdateMetadata(guid, metadata)
	if err != nil {
		const msg = "unable to update the endpoint metadata"
		slog.Error(msg, "endpoint", guid, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	return nil
}

func (p *portalProxy) GetCNSIRecord(guid string) (api.CNSIRecord, error) {
	slog.Debug("GetCNSIRecord", "endpoint", guid)
	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		return api.CNSIRecord{}, err
	}

	rec, err := cnsiRepo.Find(guid, p.Config.EncryptionKeyInBytes)
	if err != nil {
		return api.CNSIRecord{}, err
	}

	// Ensure that trailing slash is removed from the API Endpoint
	rec.APIEndpoint.Path = strings.TrimRight(rec.APIEndpoint.Path, "/")

	return rec, nil
}

// GetAdminCNSIRecordByEndpoint finds the admin-registered endpoint of the
// given type at a URL; endpoints of other types may share the URL.
func (p *portalProxy) GetAdminCNSIRecordByEndpoint(endpoint string, cnsiType string) (api.CNSIRecord, error) {
	slog.Debug("GetAdminCNSIRecordByEndpoint", "apiEndpoint", endpoint, "type", cnsiType)

	endpointList, err := p.listCNSIByAPIEndpoint(endpoint)
	if err != nil {
		return api.CNSIRecord{}, err
	}
	return p.pickAdminCNSIRecord(endpointList, cnsiType)
}

// GetUserConnectedAdminCNSIRecordByEndpoint is GetAdminCNSIRecordByEndpoint
// limited to the endpoints the user is connected to (their own live token,
// not a shared one). Duplicates are allowed, so the user may use one of
// several at the URL; that one is the user's choice.
func (p *portalProxy) GetUserConnectedAdminCNSIRecordByEndpoint(endpoint string, cnsiType string, userGUID string) (api.CNSIRecord, error) {
	slog.Debug("GetUserConnectedAdminCNSIRecordByEndpoint", "apiEndpoint", endpoint, "type", cnsiType, "user", userGUID)

	endpointList, err := p.listCNSIByAPIEndpoint(endpoint)
	if err != nil {
		return api.CNSIRecord{}, err
	}
	connected, err := p.ListEndpointsByUser(userGUID)
	if err != nil {
		return api.CNSIRecord{}, err
	}
	isConnected := make(map[string]bool, len(connected))
	for _, ce := range connected {
		isConnected[ce.GUID] = true
	}

	mine := []*api.CNSIRecord{}
	for _, rec := range endpointList {
		if isConnected[rec.GUID] {
			mine = append(mine, rec)
		}
	}
	return p.pickAdminCNSIRecord(mine, cnsiType)
}

// pickAdminCNSIRecord picks the admin-registered endpoint of the given type,
// preferring one on the console's client: the login hook links the console's
// token into it, and only that client can refresh the token. Duplicates are
// allowed, so several may be on that client; the one with the auto-register
// name wins. Otherwise the first by name, then GUID, as the database returns
// them in no set order.
func (p *portalProxy) pickAdminCNSIRecord(endpointList []*api.CNSIRecord, cnsiType string) (api.CNSIRecord, error) {
	var rec *api.CNSIRecord
	consoleClient := p.GetConfig().CFClient
	autoRegName := p.GetConfig().AutoRegisterName()
	endpointList = slices.Clone(endpointList)
	slices.SortFunc(endpointList, func(a, b *api.CNSIRecord) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.GUID, b.GUID))
	})
	for _, endpoint := range endpointList {
		if len(endpoint.Creator) != 0 || endpoint.CNSIType != cnsiType {
			continue
		}
		if endpoint.ClientId == consoleClient {
			if endpoint.Name == autoRegName {
				rec = endpoint
				break
			}
			if rec == nil || rec.ClientId != consoleClient {
				rec = endpoint
			}
		} else if rec == nil {
			rec = endpoint
		}
	}

	if rec == nil {
		return api.CNSIRecord{}, fmt.Errorf("can not find admin CNSIRecord by given endpoint")
	}

	// Ensure that trailing slash is removed from the API Endpoint
	rec.APIEndpoint.Path = strings.TrimRight(rec.APIEndpoint.Path, "/")

	return *rec, nil
}

func (p *portalProxy) setCNSIRecord(guid string, c api.CNSIRecord) error {
	slog.Debug("setCNSIRecord", "endpoint", guid)
	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	err = cnsiRepo.Save(guid, c, p.Config.EncryptionKeyInBytes)
	if err != nil {
		const msg = "unable to save the CNSI record"
		slog.Error(msg, "endpoint", guid, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	return nil
}

func (p *portalProxy) unsetCNSIRecord(guid string) error {
	slog.Debug("unsetCNSIRecord", "endpoint", guid)
	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	// Lookup the endpoint, so can pass the information to the plugins
	endpoint, lookupErr := cnsiRepo.Find(guid, p.Config.EncryptionKeyInBytes)

	// Delete the endpoint
	err = cnsiRepo.Delete(guid)
	if err != nil {
		const msg = "unable to delete the CNSI record"
		slog.Error(msg, "endpoint", guid, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	if lookupErr == nil {
		// Notify plugins if they support the notification interface
		for _, plugin := range p.Plugins {
			if notifier, ok := plugin.(api.EndpointNotificationPlugin); ok {
				notifier.OnEndpointNotification(api.EndpointUnregisterAction, &endpoint)
			}
		}
	}

	return nil
}

func (p *portalProxy) SaveEndpointToken(cnsiGUID string, userGUID string, tokenRecord api.TokenRecord) error {
	slog.Debug("SaveEndpointToken", "endpoint", cnsiGUID, "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		return err
	}

	return tokenRepo.SaveCNSIToken(cnsiGUID, userGUID, tokenRecord, p.Config.EncryptionKeyInBytes)
}

func (p *portalProxy) DeleteEndpointToken(cnsiGUID string, userGUID string) error {
	slog.Debug("DeleteEndpointToken", "endpoint", cnsiGUID, "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		return err
	}

	return tokenRepo.DeleteCNSIToken(cnsiGUID, userGUID)
}

func (p *portalProxy) GetCNSITokenRecord(cnsiGUID string, userGUID string) (api.TokenRecord, bool) {
	slog.Debug("GetCNSITokenRecord", "endpoint", cnsiGUID, "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		return api.TokenRecord{}, false
	}

	tr, err := tokenRepo.FindCNSIToken(cnsiGUID, userGUID, p.Config.EncryptionKeyInBytes)
	if err != nil {
		return api.TokenRecord{}, false
	}

	return tr, true
}

func (p *portalProxy) GetCNSITokenRecordWithDisconnected(cnsiGUID string, userGUID string) (api.TokenRecord, bool) {
	slog.Debug("GetCNSITokenRecordWithDisconnected", "endpoint", cnsiGUID, "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		return api.TokenRecord{}, false
	}

	tr, err := tokenRepo.FindCNSITokenIncludeDisconnected(cnsiGUID, userGUID, p.Config.EncryptionKeyInBytes)
	if err != nil {
		return api.TokenRecord{}, false
	}

	return tr, true
}

func (p *portalProxy) ListEndpointsByUser(userGUID string) ([]*api.ConnectedEndpoint, error) {
	slog.Debug("ListCEndpointsByUser", "user", userGUID)
	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return nil, fmt.Errorf(dbReferenceError, err)
	}

	cnsiList, err := cnsiRepo.ListByUser(userGUID)
	if err != nil {
		slog.Debug("unable to list the endpoints", "user", userGUID, "error", err)
		return nil, err
	}

	return cnsiList, nil
}

// Uopdate the Access Token, Refresh Token and Token Expiry for a token
func (p *portalProxy) updateTokenAuth(userGUID string, t api.TokenRecord) error {
	slog.Debug("updateTokenAuth", "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	err = tokenRepo.UpdateTokenAuth(userGUID, t, p.Config.EncryptionKeyInBytes)
	if err != nil {
		const msg = "unable to update the token"
		slog.Error(msg, "user", userGUID, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	return nil
}

func (p *portalProxy) startCNSITokenRefreshRoutines() error {
	slog.Debug("startCNSITokenRefreshRoutines")

	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	tokens, err := tokenRepo.ListAllEnabledConnectedCNSITokens(p.Config.EncryptionKeyInBytes)
	if err != nil {
		const msg = "unable to list the enabled and connected CNSI tokens"
		slog.Error(msg, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	for _, token := range tokens {
		p.refreshRoutines.wg.Add(1)
		go p.refreshToken(token)
	}

	return nil
}

// refreshableAuthType reports whether a token row is refreshed by the
// background routines. Rows from before the auth type was recorded have none
// and are OAuth2.
func refreshableAuthType(authType string) bool {
	return authType == "" || authType == api.AuthTypeOAuth2
}

func (p *portalProxy) refreshToken(token api.BackupTokenRecord) {
	slog.Debug("refreshToken", "endpoint", token.EndpointGUID, "user", token.UserGUID)
	defer p.refreshRoutines.wg.Done()
	// Only OAuth2 rows have a token endpoint to refresh against; the other
	// auth types keep their own material in the refresh token field.
	if !refreshableAuthType(token.TokenRecord.AuthType) {
		return
	}
	for {
		endpoint, err := p.GetCNSIRecord(token.EndpointGUID)
		if err != nil {
			// Check if the endpoint doesn't exist anymore, if so shut down routine
			// Depends on the implementation of EndpointRepository interface from api/cnsis.go,
			// but all current implementations pass through to repository/cnsis/pgsql_cnsis.go line 308 eventually
			if err.Error() == "No match for that Endpoint" {
				slog.Info("endpoint no longer exists, shutting down the token refresher routine", "endpoint", token.EndpointGUID)
				return
			}
			// If any other error occurred, log it and retry
			slog.Error("could not retrieve the endpoint record to refresh the CNSI token",
				"endpoint", token.EndpointGUID, "token", token.TokenRecord.TokenGUID, "error", err)
			continue
		}
		expiry := time.Unix(token.TokenRecord.TokenExpiry, 0)
		select {
		case <-time.After(time.Until(expiry)):
		case <-p.refreshRoutines.context.Done():
			return
		}

		updatedTokenRecord, err := p.RefreshOAuthToken(endpoint.SkipSSLValidation, token.EndpointGUID, token.UserGUID, endpoint.ClientId, endpoint.ClientSecret, endpoint.TokenEndpoint)
		if err != nil {
			slog.Error("could not refresh the CNSI token",
				"endpoint", token.EndpointGUID, "token", token.TokenRecord.TokenGUID, "error", err)
			continue
		}
		token.TokenRecord = updatedTokenRecord
	}
}

func (p *portalProxy) setCNSITokenRecord(cnsiGUID string, userGUID string, t api.TokenRecord) error {
	slog.Debug("setCNSITokenRecord", "endpoint", cnsiGUID, "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	err = tokenRepo.SaveCNSIToken(cnsiGUID, userGUID, t, p.Config.EncryptionKeyInBytes)
	if err != nil {
		const msg = "unable to save the CNSI token"
		slog.Error(msg, "endpoint", cnsiGUID, "user", userGUID, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	if p.Config.AutoRefreshCNSITokens {
		p.refreshRoutines.wg.Add(1)
		go p.refreshToken(api.BackupTokenRecord{TokenRecord: t, UserGUID: userGUID, EndpointGUID: cnsiGUID})
	}

	return nil
}

func (p *portalProxy) unsetCNSITokenRecord(cnsiGUID string, userGUID string) error {
	slog.Debug("unsetCNSITokenRecord", "endpoint", cnsiGUID, "user", userGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	err = tokenRepo.DeleteCNSIToken(cnsiGUID, userGUID)
	if err != nil {
		const msg = "unable to delete the CNSI token"
		slog.Error(msg, "endpoint", cnsiGUID, "user", userGUID, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	return nil
}

func (p *portalProxy) unsetCNSITokenRecords(cnsiGUID string) error {
	slog.Debug("unsetCNSITokenRecords", "endpoint", cnsiGUID)
	tokenRepo, err := p.GetStoreFactory().TokenStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	err = tokenRepo.DeleteCNSITokens(cnsiGUID)
	if err != nil {
		const msg = "unable to delete the CNSI tokens"
		slog.Error(msg, "endpoint", cnsiGUID, "error", err)
		return fmt.Errorf("%s: %w", msg, err)
	}

	return nil
}

// updateEndpoint godoc
// @Summary Edit endpoint
// @Description
// @Tags admin
// @Accept	x-www-form-urlencoded
// @Produce	json
// @Param id path string true "Endpoint GUID"
// @Param name formData string true "Endpoint name"
// @Param skipSSL formData string false "Skip SSL" Enums(true, false)
// @Param setClientInfo formData string false "Set client info" Enums(true, false)
// @Param clientID formData string false "Client ID"
// @Param clientSecret formData string false "Client secret"
// @Param allowSSO formData string false "Allow SSO" Enums(true, false)
// @Success 200
// @Failure 400 {object} api.ErrorResponseBody "Error response"
// @Failure 401 {object} api.ErrorResponseBody "Error response"
// @Security ApiKeyAuth
// @Router /endpoints/{id} [post]
func (p *portalProxy) updateEndpoint(ec *echo.Context) error {
	slog.Debug("updateEndpoint")

	params := new(api.UpdateEndpointParams)
	if err := ec.Bind(params); err != nil {
		return err
	}

	// The route's permission check ran against the path id, so that is the
	// endpoint to change. A body or query id may repeat it, never replace it.
	if pathID := ec.Param("id"); len(pathID) > 0 {
		if len(params.ID) > 0 && params.ID != pathID {
			return api.NewHTTPShadowError(
				http.StatusBadRequest,
				"Endpoint id does not match the request path",
				"Endpoint update refused: id %q differs from path id %q", params.ID, pathID)
		}
		params.ID = pathID
	}

	// Check we have an ID
	if len(params.ID) == 0 {
		return api.NewHTTPShadowError(
			http.StatusBadRequest,
			"Missing target endpoint",
			"Need Endpoint ID")
	}

	cnsiRepo, err := p.GetStoreFactory().EndpointStore()
	if err != nil {
		slog.Error("unable to establish a database reference", "error", err)
		return fmt.Errorf(dbReferenceError, err)
	}

	endpoint, err := cnsiRepo.Find(params.ID, p.Config.EncryptionKeyInBytes)
	if err != nil {
		return fmt.Errorf("could not find the endpoint %s: '%v'", params.ID, err)
	}

	updates := false

	// Update name
	name := params.Name
	if len(name) > 0 {
		endpoint.Name = name
		updates = true
	}

	// CA Cert - only when sent; an empty value clears it
	if params.CACert != nil && endpoint.CACert != *params.CACert {
		endpoint.CACert = *params.CACert
		updates = true
	}

	// Skip SSL validation
	skipSSL := params.SkipSSL
	if len(skipSSL) > 0 {
		v, err := strconv.ParseBool(skipSSL)
		if err == nil {
			if v != endpoint.SkipSSLValidation {
				// SSL Validation value changed
				endpoint.SkipSSLValidation = v
				updates = true
				if !v {
					// Skip SSL validation is OFF - so check we can communicate with the endpoint
					plugin, err := p.GetEndpointTypeSpec(endpoint.CNSIType)
					if err != nil {
						return fmt.Errorf("can not get endpoint type for %s: '%v'", endpoint.CNSIType, err)
					}
					_, _, err = plugin.Info(endpoint.APIEndpoint.String(), endpoint.SkipSSLValidation, endpoint.CACert)
					if err != nil {
						if ok, detail := isSSLRelatedError(err); ok {
							return api.NewHTTPShadowError(
								http.StatusForbidden,
								"SSL error - "+detail,
								"There is a problem with the server Certificate - %s",
								detail)
						}
						return api.NewHTTPShadowError(
							http.StatusBadRequest,
							fmt.Sprintf("Could not validate endpoint: %v", err),
							"Could not validate endpoint: %v",
							err)
					}
				}
			}
		}
	}

	// Client ID and Client Secret
	setClientInfo := params.SetClientInfo
	isSet, err := strconv.ParseBool(setClientInfo)
	if err == nil && isSet {
		userID, _ := p.GetSessionStringValue(ec, "user_id")
		var clientErr error
		endpoint.ClientId, endpoint.ClientSecret, clientErr = p.clientForCreator(userID, params.ClientID, params.ClientSecret)
		if clientErr != nil {
			return clientErr
		}
		updates = true
	}

	// Allow SSO
	allowSSO := params.AllowSSO
	if len(allowSSO) > 0 {
		v, err := strconv.ParseBool(allowSSO)
		if err == nil {
			if v != endpoint.SSOAllowed {
				// Allow SSO value changed
				endpoint.SSOAllowed = v
				updates = true
			}
		}
	}

	// Apply updates
	if updates {
		err := cnsiRepo.Update(endpoint, p.Config.EncryptionKeyInBytes)
		if err != nil {
			return fmt.Errorf("could not update the endpoint %s: '%v'", params.ID, err)
		}
	}

	// Notify plugins if they support the notification interface
	for _, plugin := range p.Plugins {
		if notifier, ok := plugin.(api.EndpointNotificationPlugin); ok {
			notifier.OnEndpointNotification(api.EndpointUpdateAction, &endpoint)
		}
	}

	return nil
}
