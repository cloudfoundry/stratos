/**
 * Route and domain composition (GH #5702) from one drain of routes and one of
 * domains: how routes spread over domains, which domains are shared or
 * private, and which routes have more than one destination. Pure — the
 * measurement service fetches, the export and the page project.
 */
import { StDomain, StRoute } from '../../services/endpoint-data/stratos-types';
import { RankedRow, rank } from './shape-rank';

export interface DomainRoutes {
  guid: string;
  name: string;
  /** Private = owned by one org; shared = no owning org (global or shared into orgs). */
  scope: 'shared' | 'private';
  routes: number;
}

export interface MultiDestinationRoute {
  guid: string;
  url: string;
  destinations: number;
}

export interface RouteSummary {
  /** Every domain, including those with no routes. */
  domains: DomainRoutes[];
  /** Most destinations first. */
  multiDestination: MultiDestinationRoute[];
  /** Routes with 0, 1 or 2+ destinations. */
  byDestinations: Record<'0' | '1' | '2+', number>;
  routeCount: number;
}

/**
 * A route's destinations are the apps it maps to, one per destination entry:
 * an app mapped twice (two ports) counts twice, as CF lists it.
 */
export const summarizeRoutes = (routes: StRoute[], domains: StDomain[]): RouteSummary => {
  const perDomain = new Map<string, number>();
  const byDestinations = { '0': 0, '1': 0, '2+': 0 };
  const multiDestination: MultiDestinationRoute[] = [];
  for (const route of routes) {
    perDomain.set(route.domainGuid, (perDomain.get(route.domainGuid) ?? 0) + 1);
    const destinations = route.appGuids?.length ?? 0;
    byDestinations[destinations === 0 ? '0' : destinations === 1 ? '1' : '2+']++;
    if (destinations > 1) {
      multiDestination.push({ guid: route.guid, url: route.url, destinations });
    }
  }
  multiDestination.sort((a, b) => b.destinations - a.destinations || a.url.localeCompare(b.url));
  return {
    domains: domains.map(d => ({
      guid: d.guid,
      name: d.name,
      scope: d.owningOrgGuid ? 'private' : 'shared',
      routes: perDomain.get(d.guid) ?? 0,
    })),
    multiDestination,
    byDestinations,
    routeCount: routes.length,
  };
};

export interface RouteBoards {
  domainsByRoutes: RankedRow[];
  routesByDestinations: RankedRow[];
}

/**
 * Named views of a routes measurement. Neither the domain nor the route has a
 * console page of its own, so rows link to the endpoint's routes tab.
 */
export const routeBoards = (cfGuid: string, summary: RouteSummary): RouteBoards => {
  const link = ['/cloud-foundry', cfGuid, 'routes'];
  return {
    domainsByRoutes: rank(summary.domains.map(d => ({ guid: d.guid, name: d.name, value: d.routes, link }))),
    routesByDestinations: rank(
      summary.multiDestination.map(r => ({ guid: r.guid, name: r.url, value: r.destinations, link }))
    ),
  };
};
