package monocular

import (
	"errors"
	"sort"

	"github.com/cloudfoundry/stratos/src/jetstream/api"
	"github.com/cloudfoundry/stratos/src/jetstream/plugins/monocular/store"
	"github.com/labstack/echo/v5"
)

// The chart store holds the charts of every Helm repository endpoint. Reads on
// behalf of a user are limited to the endpoints that user can see: the shared
// (system) endpoints and the user's own.

// visibleEndpoints returns the endpoints the request's user can see, by GUID.
func (m *Monocular) visibleEndpoints(c *echo.Context) (map[string]*api.CNSIRecord, error) {
	list, err := m.portalProxy.ListVisibleEndpoints(c)
	if err != nil {
		return nil, err
	}
	visible := make(map[string]*api.CNSIRecord, len(list))
	for _, ep := range list {
		visible[ep.GUID] = ep
	}
	return visible, nil
}

// filterVisibleCharts keeps only the charts that belong to a visible endpoint.
func filterVisibleCharts(charts []*store.ChartStoreRecord, visible map[string]*api.CNSIRecord) []*store.ChartStoreRecord {
	out := make([]*store.ChartStoreRecord, 0, len(charts))
	for _, chart := range charts {
		if _, ok := visible[chart.EndpointID]; ok {
			out = append(out, chart)
		}
	}
	return out
}

// selectVisibleVersions narrows the versions of one chart, which may come from
// several endpoints that share a repository name, to a single visible endpoint.
// A shared endpoint wins over a user's own; ties go to the lowest GUID so the
// answer does not depend on row order.
func selectVisibleVersions(charts []*store.ChartStoreRecord, visible map[string]*api.CNSIRecord) []*store.ChartStoreRecord {
	var chosen string
	var chosenOwned, found bool
	for _, chart := range charts {
		ep, ok := visible[chart.EndpointID]
		if !ok {
			continue
		}
		owned := len(ep.Creator) != 0
		if !found || (chosenOwned && !owned) || (chosenOwned == owned && chart.EndpointID < chosen) {
			chosen, chosenOwned, found = chart.EndpointID, owned, true
		}
	}
	out := make([]*store.ChartStoreRecord, 0, len(charts))
	for _, chart := range charts {
		if found && chart.EndpointID == chosen {
			out = append(out, chart)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].EndpointID < out[j].EndpointID })
	return out
}

// resolveChartVersions gets all versions of a chart from the endpoint the
// request's user can see.
func (m *Monocular) resolveChartVersions(c *echo.Context, repo, name string) ([]*store.ChartStoreRecord, error) {
	all, err := m.ChartStore.GetChartVersions(repo, name)
	if err != nil {
		return nil, err
	}
	visible, err := m.visibleEndpoints(c)
	if err != nil {
		return nil, err
	}
	return selectVisibleVersions(all, visible), nil
}

// resolveChart gets one chart version, or the latest when version is empty,
// from the endpoint the request's user can see.
func (m *Monocular) resolveChart(c *echo.Context, repo, name, version string) (*store.ChartStoreRecord, error) {
	versions, err := m.resolveChartVersions(c, repo, name)
	if err != nil {
		return nil, err
	}
	for _, chart := range versions {
		if (len(version) == 0 && chart.IsLatest) || (len(version) != 0 && chart.Version == version) {
			return chart, nil
		}
	}
	return nil, errors.New("No match for that chart")
}
