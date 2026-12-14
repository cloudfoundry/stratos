/**
 * The detail (named) foundation export (GH #5702) — the same drains the
 * anonymous export (#5703) projects, with identity kept: org, space and app
 * names and GUIDs, quota links, measured roles and service bindings.
 *
 * Two things this file owns that the tree builder does not:
 *
 *  - `drains`: when each contributing pass last ran, so a reader can tell a
 *    fresh file from a stale one without trusting `collected_at` alone;
 *  - `truncated`: the datasets that are known page-capped. The services drain
 *    takes page 1 only, so a big foundation's instances and bindings are a
 *    prefix, not the set. Naming them is the difference between an incomplete
 *    file and a misleading one.
 */
import { buildServiceDistributions, ServiceDistributions } from './shape-services';
import { buildLifecycleComposition } from './shape-lifecycle';
import { Distribution } from './shape-stats';
import { buildDetailTree, DetailOrphans, DetailOrg, DetailTreeInput } from './detail-shape';
import {
  BindingRatios,
  buildBindingRatios,
  buildEnvironment,
  buildRouteComposition,
  buildTotals,
  ExportEnvironment,
  RouteComposition,
  ShapeDrains,
  SessionTotals,
} from './shape-export';
import { LifecycleComposition } from './shape-lifecycle';
import { DomainRoutes, MultiDestinationRoute } from './shape-routes';
import {
  MeasuredBindings,
  MeasuredEnvironment,
  MeasuredLifecycle,
  MeasuredQuotas,
  MeasuredRoutes,
  MeasuredTotals,
  MeasuredUserKinds,
} from './shape-measure.service';
import { buildTimings, ExportTimings, MeasuredTimings } from './shape-timings';
import {
  buildQuotaComposition,
  orgMemoryRows,
  QuotaComposition,
  QuotaDefinition,
  quotaDefinitions,
  SpaceQuotaDefinition,
} from './shape-quotas';
import { UserKinds } from './shape-users';

export const DETAIL_COVERAGE_NOTE =
  "This export names the resources visible to the collecting user on this endpoint; it makes no completeness claim.";

/** The services drain's per-page ceiling (endpoint-data.service.ts detailPerPage). */
export const SERVICES_PAGE_CAP = 500;

export interface DetailExportInput {
  endpoint: { guid: string; name: string };
  entities: DetailTreeInput;
  sessionTotals: SessionTotals;
  drains: ShapeDrains;
  /** Drain name → when it last ran; null for one that has not. */
  drainStamps: Record<string, Date | null>;
  collectedAt: Date;
  measuredTotals?: MeasuredTotals;
  measuredBindings?: MeasuredBindings;
  measuredEnvironment?: MeasuredEnvironment;
  measuredTimings?: MeasuredTimings;
  operationsMs?: Record<string, number>;
  measuredRoutes?: MeasuredRoutes;
  measuredLifecycle?: MeasuredLifecycle;
  measuredQuotas?: MeasuredQuotas;
  measuredUserKinds?: MeasuredUserKinds;
  /** The foundation's defined buildpack names, which tell custom buildpacks from system ones in the tallies. */
  buildpacksDefined?: string[];
  /** When the roles measure ran — its absence is why `roles` keys are missing. */
  rolesFetchedAt?: Date;
}

export interface DetailAppLifecycle {
  guid: string;
  /** Absent when the app is not in the apps drain. */
  name?: string;
  type: string;
  buildpacks: string[];
  stack?: string;
  pinned: boolean;
}

export interface DetailOrgMemory {
  guid: string;
  name: string;
  /** The org's quota name; empty when it is not among the measured definitions. */
  quota: string;
  used_mb: number;
  /** null = unlimited (or an unknown quota). */
  limit_mb: number | null;
  pct: number | null;
}

/** Named: the quota definitions with who holds them, and each org's memory against its limit. */
export interface DetailQuotas {
  org_quotas: QuotaDefinition[];
  space_quotas: SpaceQuotaDefinition[];
  /** Present when the orgs and apps drains ran. */
  org_memory?: DetailOrgMemory[];
}

/** Counts by kind; `source` says UAA was not consulted. */
export type DetailUserKinds = UserKinds & { source: string; total: number };

export interface DetailExport {
  schema_version: 1;
  mode: 'detail';
  endpoint: { guid: string; name: string };
  collected_at: string;
  coverage_note: string;
  /** Drain name → ISO timestamp; null = never ran this session. */
  drains: Record<string, string | null>;
  /** Datasets present here as a page-capped prefix rather than the whole set. */
  truncated?: string[];
  totals: Record<string, number>;
  environment?: ExportEnvironment;
  timings?: ExportTimings;
  /** The binding ratios, when the bindings measurement ran. */
  distributions?: BindingRatios & Partial<ServiceDistributions> & { routes_per_domain?: Distribution | null };
  /** Present when the routes measurement ran: the tallies the anonymous export carries. */
  composition?: Partial<RouteComposition['composition']> & Partial<LifecycleComposition> & Partial<QuotaComposition>;
  /** Named: every app's lifecycle type, buildpacks, stack and whether it pins its buildpacks. */
  app_lifecycle?: DetailAppLifecycle[];
  quotas?: DetailQuotas;
  user_kinds?: DetailUserKinds;
  /** Named: every domain with its route count and scope. */
  domains?: DomainRoutes[];
  /** Named: routes with more than one destination. */
  multi_destination_routes?: MultiDestinationRoute[];
  organizations: DetailOrg[];
  orphans: DetailOrphans;
}

/**
 * Names the page-capped datasets. Instances have a count to compare against;
 * bindings have none, so a full page is the only signal available — it reads
 * as truncated, which errs toward warning rather than silence.
 */
/** The loaded service instances are a prefix of what the session counted. */
export const serviceInstancesTruncated = (loaded: number, counted: number): boolean => loaded < counted;

const truncatedSets = (input: DetailExportInput): string[] => {
  const { entities, sessionTotals } = input;
  const truncated: string[] = [];
  if (entities.serviceInstances && serviceInstancesTruncated(entities.serviceInstances.length, sessionTotals.serviceInstances)) {
    truncated.push('service_instances');
  }
  if (entities.bindings && entities.bindings.length >= SERVICES_PAGE_CAP) {
    truncated.push('service_bindings');
  }
  return truncated;
};

export const buildDetailExport = (input: DetailExportInput): DetailExport => {
  const truncated = truncatedSets(input);
  const drains: Record<string, string | null> = {};
  for (const [name, fetchedAt] of Object.entries(input.drainStamps)) {
    drains[name] = fetchedAt ? fetchedAt.toISOString() : null;
  }
  if (input.rolesFetchedAt) {
    drains['roles'] = input.rolesFetchedAt.toISOString();
  }
  if (input.measuredQuotas) {
    drains['quotas'] = input.measuredQuotas.fetchedAt.toISOString();
  }
  if (input.measuredUserKinds) {
    drains['user_kinds'] = input.measuredUserKinds.fetchedAt.toISOString();
  }

  const { organizations, orphans } = buildDetailTree(input.entities);
  const environment = buildEnvironment(input.measuredEnvironment);
  const timings = buildTimings(input.measuredTimings, input.operationsMs);
  const ratios = buildBindingRatios(input.sessionTotals, input.drains, input.measuredBindings);
  const routes = input.measuredRoutes && buildRouteComposition(input.measuredRoutes);
  // A page-capped prefix of instances would understate the heavy offerings.
  const services =
    input.entities.serviceInstances && !truncated.includes('service_instances')
      ? buildServiceDistributions(input.entities.serviceInstances)
      : undefined;
  const lifecycle = input.measuredLifecycle;
  const appNames = new Map((input.entities.apps ?? []).map(a => [a.guid, a.name]));
  const measuredQuotas = input.measuredQuotas;
  const { orgs, spaces, apps } = input.entities;
  const composition = {
    ...routes?.composition,
    ...(measuredQuotas && buildQuotaComposition(orgs, apps, measuredQuotas.orgQuotas, measuredQuotas.spaceQuotas)),
    ...(lifecycle && buildLifecycleComposition(lifecycle.apps, input.buildpacksDefined)),
  };
  const distributions = { ...ratios, ...routes?.distributions, ...services };

  return {
    schema_version: 1,
    mode: 'detail',
    endpoint: input.endpoint,
    collected_at: input.collectedAt.toISOString(),
    coverage_note: DETAIL_COVERAGE_NOTE,
    drains,
    ...(truncated.length && { truncated }),
    totals: buildTotals(input.sessionTotals, input.drains, input.measuredTotals),
    ...(environment && { environment }),
    ...(timings && { timings }),
    ...(Object.keys(distributions).length && { distributions }),
    ...(Object.keys(composition).length && { composition }),
    ...(measuredQuotas && {
      quotas: {
        ...quotaDefinitions(orgs, measuredQuotas.orgQuotas, spaces, measuredQuotas.spaceQuotas),
        ...(apps && {
          org_memory: orgMemoryRows(input.endpoint.guid, orgs, apps, measuredQuotas.orgQuotas).map(r => ({
            guid: r.guid,
            name: r.name,
            quota: r.quotaName,
            used_mb: r.usedMb,
            limit_mb: r.limitMb,
            pct: r.pct,
          })),
        }),
      },
    }),
    ...(input.measuredUserKinds && {
      user_kinds: {
        source: 'CF API (UAA not read)',
        total: input.measuredUserKinds.total,
        ...input.measuredUserKinds.kinds,
      },
    }),
    ...(lifecycle && {
      app_lifecycle: lifecycle.apps.map(a => ({
        guid: a.guid,
        ...(appNames.has(a.guid) && { name: appNames.get(a.guid) }),
        type: a.type,
        buildpacks: a.buildpacks.map(b => b.name || b.buildpackName || b.detectOutput || ''),
        ...(a.stack && { stack: a.stack }),
        pinned: a.pinned,
      })),
    }),
    ...(input.measuredRoutes && {
      domains: input.measuredRoutes.domains,
      multi_destination_routes: input.measuredRoutes.multiDestination,
    }),
    organizations,
    orphans,
  };
};
