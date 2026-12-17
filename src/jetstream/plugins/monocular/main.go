package monocular

import (
	"errors"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/plugins/monocular/store"
	"github.com/labstack/echo/v5"
)

const (
	helmEndpointType          = "helm"
	helmHubEndpointType       = "hub"
	helmRepoEndpointType      = "repo"
	stratosPrefix             = "/pp/v1/"
	kubeReleaseNameEnvVar     = "STRATOS_HELM_RELEASE"
	cacheFolderEnvVar         = "HELM_CACHE_FOLDER"
	defaultCacheFolder        = "./.helm-cache"
	artifactHubDisabledEnvVar = "ARTIFACT_HUB_DISABLED"
	artifactHubDisabled       = "artifactHubDisabled"
	artifactHubVerifyTLSVar   = "ARTIFACT_HUB_VERIFY_TLS"
)

// Monocular is a plugin for Monocular
type Monocular struct {
	portalProxy     api.PortalProxy
	ChartStore      store.ChartStore
	FoundationDBURL string
	SyncServiceURL  string
	CacheFolder     string

	// artifactHubSkipTLS skips certificate verification for requests to
	// Artifact Hub and the Helm repositories its packages name. It is the
	// inverse of ARTIFACT_HUB_VERIFY_TLS, which defaults to true, so the
	// zero value verifies.
	artifactHubSkipTLS bool
}

type HelmHubChart struct {
	APIResponse
	Attributes *ChartVersion `json:"attributes"`
}

type HelmHubChartResponse struct {
	Data HelmHubChart `json:"data"`
}

func init() {
	api.AddPlugin("monocular", []string{"kubernetes"}, Init)
}

// Init creates a new Monocular
func Init(portalProxy api.PortalProxy) (api.StratosPlugin, error) {
	store.InitRepositoryProvider(portalProxy.GetConfig().DatabaseProviderName)
	return &Monocular{portalProxy: portalProxy}, nil
}

// Init performs plugin initialization
func (m *Monocular) Init() error {
	slog.Debug("monocular plugin init")

	if val, ok := m.portalProxy.Env().Lookup(artifactHubDisabledEnvVar); ok {
		m.portalProxy.GetConfig().PluginConfig[artifactHubDisabled] = val
	} else {
		m.portalProxy.GetConfig().PluginConfig[artifactHubDisabled] = "false"
	}

	m.artifactHubSkipTLS = !parseBoolSetting(m.portalProxy.Env().String(artifactHubVerifyTLSVar, ""), true)

	m.CacheFolder = m.portalProxy.Env().String(cacheFolderEnvVar, defaultCacheFolder)
	folder, err := filepath.Abs(m.CacheFolder)
	if err != nil {
		return err
	}
	m.CacheFolder = folder
	slog.Info("using helm chart cache folder", "folder", m.CacheFolder)

	// Check that the folder exists - try to make it, if not
	if _, err := os.Stat(m.CacheFolder); os.IsNotExist(err) {
		slog.Info("helm chart cache folder does not exist, creating it", "folder", m.CacheFolder)
		if err := os.MkdirAll(m.CacheFolder, os.ModePerm); err != nil {
			slog.Warn("could not create the helm chart cache folder", "folder", m.CacheFolder, "error", err)
			return err
		}
	}

	store, err := store.NewHelmChartDBStore(m.portalProxy.GetDatabaseConnection())
	if err != nil {
		slog.Error("could not get the helm chart store", "error", err)
		return err
	}

	m.ChartStore = store

	m.InitSync()
	m.syncOnStartup()
	return nil
}

// Destroy does any cleanup for the plugin on exit
func (m *Monocular) Destroy() {
	slog.Debug("monocular plugin destroy")
}

func (m *Monocular) syncOnStartup() {
	// Always sync all repositories on startup

	// Get all of the helm endpoints
	endpoints, err := m.portalProxy.ListEndpoints()
	if err != nil {
		slog.Error("helm repository startup: unable to list the endpoints to sync", "error", err)
		return
	}

	helmRepos := make(map[string]bool)
	registered := make(map[string]bool)
	for _, ep := range endpoints {
		if ep.CNSIType == helmEndpointType {
			registered[ep.GUID] = true
			if ep.SubType == helmRepoEndpointType {
				helmRepos[ep.GUID] = true
				m.Sync(api.EndpointRegisterAction, ep)
			} else {
				metadata := "{}"
				if err := m.portalProxy.UpdateEndpointMetadata(ep.GUID, metadata); err != nil {
					slog.Error("failed to reset the endpoint metadata", "endpoint", ep.GUID, "error", err)
				}
			}
		}
	}

	// Remove cache folders of endpoints that are not registered any more
	m.removeOrphanCacheFolders(registered)

	// Delete any endpoints left in the chart store that are no longer registered
	// Get all of the endpoints that we have in the Database Chart Store
	existing, err := m.ChartStore.GetEndpointIDs()
	if err != nil {
		slog.Error("helm repository startup: unable to list the chart store endpoints", "error", err)
	} else {
		for _, id := range existing {
			if _, ok := helmRepos[id]; !ok {
				slog.Warn("endpoint exists in the chart store but is no longer registered, deleting it",
					"endpoint", id)
				m.deleteChartStoreForEndpoint(id)
			}
		}
	}
}

// OnEndpointNotification handles notification that endpoint has been remoevd
func (m *Monocular) OnEndpointNotification(action api.EndpointAction, endpoint *api.CNSIRecord) {
	if endpoint.CNSIType == helmEndpointType && endpoint.SubType == helmRepoEndpointType {
		m.Sync(action, endpoint)
	} else if endpoint.CNSIType == helmEndpointType && endpoint.SubType == helmHubEndpointType && action == 1 {
		slog.Debug("deleting the artifact hub cache", "endpoint", endpoint.GUID, "name", endpoint.Name)
		if err := m.deleteCacheForEndpoint(endpoint.GUID); err != nil {
			slog.Warn("unable to delete the artifact hub cache for an endpoint", "endpoint", endpoint.GUID, "error", err)
		}
	}
}

// GetMiddlewarePlugin gets the middleware plugin for this plugin
func (m *Monocular) GetMiddlewarePlugin() (api.MiddlewarePlugin, error) {
	return nil, errors.New("Not implemented")
}

// GetEndpointPlugin gets the endpoint plugin for this plugin
func (m *Monocular) GetEndpointPlugin() (api.EndpointPlugin, error) {
	return m, nil
}

// GetRoutePlugin gets the route plugin for this plugin
func (m *Monocular) GetRoutePlugin() (api.RoutePlugin, error) {
	return m, nil
}

// AddAdminGroupRoutes adds the admin routes for this plugin to the Echo server
func (m *Monocular) AddAdminGroupRoutes(echoGroup *echo.Group) {
	// no-op
}

// AddSessionGroupRoutes adds the session routes for this plugin to the Echo server
func (m *Monocular) AddSessionGroupRoutes(echoGroup *echo.Group) {

	// ArtifactHub Icon - always get a specific version
	echoGroup.Any("/monocular/:guid/chartsvc/v1/hub/assets/:repo/:name/:version/logo", m.hubIconRoute)

	echoGroup.Any("/monocular/values/:endpoint/:repo/:name/:version", m.getChartValues)

	// API for Helm Chart Repositories - sync and sync status
	echoGroup.POST("/chartrepos/:guid", m.syncRepo)
	echoGroup.POST("/chartrepos/status", m.getRepoStatuses)

	// Routes for Chart Store
	chartSvcGroup := echoGroup.Group("/chartsvc")

	// Routes for the internal chart store

	// Get specific chart version file (used for values.yaml)
	chartSvcGroup.GET("/v1/assets/:repo/:name/versions/:version/:filename", m.getChartAndVersionFile)

	// Get specific chart version file
	chartSvcGroup.GET("/v1/charts/:repo/:name/versions/:version/files/:filename", m.getChartAndVersionFile)

	// Get specific chart version of a chart
	chartSvcGroup.GET("/v1/charts/:repo/:name/versions/:version", m.getChartVersion)

	// Get chart versions
	chartSvcGroup.GET("/v1/charts/:repo/:name/versions", m.getChartVersions)

	// Get a chart
	chartSvcGroup.GET("/v1/charts/:repo/:name", m.getChart)

	// // Get list of charts
	chartSvcGroup.GET("/v1/charts", m.listCharts)

	// Get the chart icon for a specific version
	chartSvcGroup.GET("/v1/assets/:repo/:chartName/:version/logo", m.getIcon)

	// Get the chart icon
	chartSvcGroup.GET("/v1/assets/:repo/:chartName/logo", m.getIcon)

	// ArtifactHub
	chartSvcGroup.Any("/v1/hub/:endpoint/:repo/:name/:version/:file", m.hubFileRoute)

}

// isExternalMonocularRequest .. Should this request go out to an external monocular instance? IF so returns external monocular endpoint
func (m *Monocular) isExternalMonocularRequest(c *echo.Context) (*api.CNSIRecord, error) {
	cnsiList := strings.Split(c.Request().Header.Get("x-cap-cnsi-list"), ",")

	// If this has a cnsi then test if it for an external monocular instance
	if len(cnsiList) == 1 && len(cnsiList[0]) > 0 {
		return m.validateExternalMonocularEndpoint(cnsiList[0])
	}

	return nil, nil
}

// validateExternalMonocularEndpoint .. Is this endpoint related to an external moncular instance (not stratos's)
func (m *Monocular) validateExternalMonocularEndpoint(cnsi string) (*api.CNSIRecord, error) {
	endpoint, err := m.portalProxy.GetCNSIRecord(cnsi)
	if err != nil {
		const msg = "failed to fetch endpoint"
		slog.Error(msg, "endpoint", cnsi, "error", err)
		return nil, echo.NewHTTPError(http.StatusBadRequest, msg)
	}

	if endpoint.CNSIType == helmEndpointType && endpoint.SubType != helmRepoEndpointType {
		if m.artifactHubIsDisabled() {
			return nil, echo.NewHTTPError(http.StatusInternalServerError, "Artifact Hub is disabled")
		}
		return &endpoint, nil
	}

	// The predecessor of this flag was helmHubEnabled, where != "true" meant
	// "not enabled". The rename to artifactHubDisabled inverted the meaning
	// but kept the comparison, so this rejected the request whenever Artifact
	// Hub was enabled - which is the default.
	if m.artifactHubIsDisabled() {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Artifact Hub is disabled")
	}

	return nil, nil
}

// artifactHubIsDisabled reports whether the operator has turned Artifact Hub off
func (m *Monocular) artifactHubIsDisabled() bool {
	return m.portalProxy.GetConfig().PluginConfig[artifactHubDisabled] == "true"
}

// requireHubEndpoint checks a request for an Artifact Hub route: the feature
// must be enabled and guid must be a registered Artifact Hub endpoint that the
// request's user can see.
func (m *Monocular) requireHubEndpoint(c *echo.Context, guid string) error {
	if m.artifactHubIsDisabled() {
		return echo.NewHTTPError(http.StatusNotFound, "Artifact Hub is disabled")
	}
	endpoint, err := m.portalProxy.GetCNSIRecord(guid)
	if err != nil || endpoint.CNSIType != helmEndpointType || endpoint.SubType != helmHubEndpointType {
		return echo.NewHTTPError(http.StatusNotFound, "Artifact Hub endpoint not found")
	}
	visible, err := m.visibleEndpoints(c)
	if err != nil {
		return err
	}
	if _, ok := visible[guid]; !ok {
		return echo.NewHTTPError(http.StatusNotFound, "Artifact Hub endpoint not found")
	}
	return nil
}

// hubIconRoute serves a hub chart icon once the endpoint has been checked
func (m *Monocular) hubIconRoute(c *echo.Context) error {
	if err := m.requireHubEndpoint(c, c.Param("guid")); err != nil {
		return err
	}
	return m.artifactHubGetIcon(c)
}

// hubFileRoute serves a hub chart file once the endpoint has been checked
func (m *Monocular) hubFileRoute(c *echo.Context) error {
	if err := m.requireHubEndpoint(c, c.Param("endpoint")); err != nil {
		return err
	}
	return m.artifactHubGetChartFile(c)
}

// parseBoolSetting reads a boolean setting, using the default when the value
// is empty or not a boolean.
func parseBoolSetting(value string, defaultValue bool) bool {
	if b, err := strconv.ParseBool(strings.TrimSpace(value)); err == nil {
		return b
	}
	return defaultValue
}
