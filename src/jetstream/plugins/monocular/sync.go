package monocular

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/api/env"
	"github.com/labstack/echo/v5"
)

type SyncJob struct {
	Action   api.EndpointAction
	Endpoint *api.CNSIRecord
}

type SyncMetadata struct {
	Status string `json:"status"`
	Busy   bool   `json:"busy"`
}

const (
	syncQueueSizeEnvVar  = "HELM_SYNC_QUEUE_SIZE"
	defaultSyncQueueSize = 100
)

// Sync Channel; made by InitSync with the configured size
var syncChan = make(chan SyncJob, defaultSyncQueueSize)

// syncQueueSize reads the number of helm repository syncs that may wait in
// the queue; an unset, invalid or non-positive value gives the default.
func syncQueueSize(v *env.VarSet) int {
	if val, ok := v.Lookup(syncQueueSizeEnvVar); ok {
		if n, err := strconv.Atoi(strings.TrimSpace(val)); err == nil && n > 0 {
			return n
		}
		slog.Warn("ignoring an invalid helm sync queue size", "setting", syncQueueSizeEnvVar)
	}
	return defaultSyncQueueSize
}

// InitSync starts the go routine that will sync repositories in the background
func (m *Monocular) InitSync() {
	syncChan = make(chan SyncJob, syncQueueSize(m.portalProxy.Env()))
	go m.processSyncRequests()
}

// syncRepo is endpoint to force a re-sync of a given Helm Repository
func (m *Monocular) syncRepo(c *echo.Context) error {
	slog.Debug("helm repository sync requested")

	// Lookup repository by GUID
	var p = m.portalProxy
	guid := c.Param("guid")
	endpoint, err := p.GetCNSIRecord(guid)
	if err != nil {
		const msg = "could not find helm repository"
		slog.Error(msg, "endpoint", guid, "error", err)
		return api.NewJetstreamErrorf("%s: %v", msg, err)
	}

	// Only a Helm repository endpoint the user can see may be synced
	visible, err := m.visibleEndpoints(c)
	if err != nil {
		return err
	}
	if _, ok := visible[guid]; !ok || !isHelmRepository(&endpoint) {
		return echo.NewHTTPError(http.StatusNotFound, "could not find helm repository")
	}

	// A sync that is already queued or running does not need another
	if syncInProgress(endpoint.Metadata) {
		return c.JSON(200, "OK")
	}

	if !m.scheduleSync(api.EndpointRegisterAction, &endpoint, false) {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "too many helm repository syncs are waiting, try again later")
	}

	response := "OK"
	return c.JSON(200, response)
}

// isHelmRepository is true for a Helm repository endpoint (not Artifact Hub)
func isHelmRepository(endpoint *api.CNSIRecord) bool {
	return endpoint.CNSIType == helmEndpointType && endpoint.SubType == helmRepoEndpointType
}

// syncInProgress reports whether the endpoint's metadata says a sync is
// queued or running
func syncInProgress(metadata string) bool {
	var md SyncMetadata
	if err := json.Unmarshal([]byte(metadata), &md); err != nil {
		return false
	}
	return md.Busy && (md.Status == "Pending" || md.Status == "Synchronizing")
}

// Sync schedules a sync action for the given endpoint
func (m *Monocular) Sync(action api.EndpointAction, endpoint *api.CNSIRecord) {
	m.scheduleSync(action, endpoint, true)
}

// scheduleSync carries out a sync action. When block is false a full queue
// makes it give up (false) instead of waiting for room.
func (m *Monocular) scheduleSync(action api.EndpointAction, endpoint *api.CNSIRecord, block bool) bool {
	// Delete and Update are Synchronously handled
	// Add (Sync) is handled Asynchronously via a SyncJob
	switch action {
	case 0:
		// If the sync job is busy, it won't update the status of this new job until it completes the previous one
		// Set the status to indicate it is pending
		metadata := SyncMetadata{
			Status: "Pending",
			Busy:   true,
		}
		// Add the job to the queue to be processed
		job := SyncJob{
			Action:   action,
			Endpoint: endpoint,
		}

		// Schedule a sync job
		if !block {
			select {
			case syncChan <- job:
			default:
				return false
			}
			m.updateMetadata(endpoint.GUID, metadata)
			return true
		}
		m.updateMetadata(endpoint.GUID, metadata)
		syncChan <- job
	case 1:
		slog.Debug("deleting helm repository", "endpoint", endpoint.GUID, "name", endpoint.Name)
		m.deleteChartStoreForEndpoint(endpoint.GUID)
	case 2:
		slog.Debug("helm repository updated, renaming the repository field in the associated charts",
			"endpoint", endpoint.GUID, "name", endpoint.Name)
		if err := m.ChartStore.RenameEndpoint(endpoint.GUID, endpoint.Name); err != nil {
			slog.Error("failed to rename the helm repository in the chart store",
				"endpoint", endpoint.GUID, "name", endpoint.Name, "error", err)
		}
	}
	return true
}

func (m *Monocular) deleteChartStoreForEndpoint(id string) {
	// Delete the records from the database
	if err := m.ChartStore.DeleteForEndpoint(id); err != nil {
		slog.Warn("unable to delete the helm charts for an endpoint", "endpoint", id, "error", err)
	}

	// Delete files from the cache
	if err := m.deleteCacheForEndpoint(id); err != nil {
		slog.Warn("unable to delete the helm chart cache for an endpoint", "endpoint", id, "error", err)
	}
}

func (m *Monocular) processSyncRequests() {
	slog.Info("helm repository sync worker started")
	for job := range syncChan {
		m.processSyncJob(job)
	}
	slog.Debug("helm repository sync worker finished")
}

func (m *Monocular) updateMetadata(endpoint string, metadata SyncMetadata) {
	err := m.portalProxy.UpdateEndpointMetadata(endpoint, marshalSyncMetadata(metadata))
	if err != nil {
		slog.Error("failed to update the endpoint metadata", "endpoint", endpoint, "error", err)
	}
}

func marshalSyncMetadata(metadata SyncMetadata) string {
	jsonString, err := json.Marshal(metadata)
	if err != nil {
		return ""
	}
	return string(jsonString)
}

// processSyncJob runs one sync job. A panic while handling a repository's
// index is logged and the repository marked failed, so one bad index cannot
// stop the sync worker or the process.
func (m *Monocular) processSyncJob(job SyncJob) {
	defer func() {
		if r := recover(); r != nil {
			slog.Error("helm repository sync panicked",
				"endpoint", job.Endpoint.GUID, "name", job.Endpoint.Name, "panic", r)
			m.updateMetadata(job.Endpoint.GUID, SyncMetadata{Status: "Sync Failed", Busy: false})
		}
	}()
	slog.Debug("processing a helm repository sync job",
		"endpoint", job.Endpoint.GUID, "name", job.Endpoint.Name)
	metadata := SyncMetadata{
		Status: "Synchronizing",
		Busy:   true,
	}
	m.updateMetadata(job.Endpoint.GUID, metadata)

	chartIndexURL := job.Endpoint.APIEndpoint.String()
	metadata.Status = "Synchronized"
	metadata.Busy = false
	err := m.syncHelmRepository(job.Endpoint.GUID, job.Endpoint.Name, chartIndexURL)
	if err != nil {
		slog.Warn("helm repository sync failed",
			"endpoint", job.Endpoint.GUID, "name", job.Endpoint.Name, "error", err)
		metadata.Status = "Sync Failed"
	}

	// Update the job status
	m.updateMetadata(job.Endpoint.GUID, metadata)
}
