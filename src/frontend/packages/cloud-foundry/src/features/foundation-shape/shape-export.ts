/**
 * The anonymous foundation shape export (GH #5703): a pure projection of the
 * shape the page has measured, in the schema_version 1 format the reference
 * collector established. Identity is stripped by construction — nothing named
 * enters the export except ecosystem vocabulary (stack and buildpack names).
 *
 * Honesty rules: a key is present only when its data was actually measured
 * this session (never-loaded ≠ empty — a drained-but-empty distribution
 * exports as null, an un-run drain exports as nothing), and every export
 * carries the standing coverage note because completeness cannot be
 * determined from the data itself.
 */
import { StServiceInstance } from '../../services/endpoint-data/stratos-types';
import { buildLifecycleComposition, LifecycleComposition } from './shape-lifecycle';
import { SessionShape } from './session-shape';
import { QuotaComposition } from './shape-quotas';
import { buildServiceDistributions, ServiceDistributions } from './shape-services';
import { dist, Distribution, TopShare } from './shape-stats';
import {
  MeasuredBindings,
  MeasuredEcosystem,
  MeasuredEnvironment,
  MeasuredLifecycle,
  MeasuredRoutes,
  MeasuredTotals,
} from './shape-measure.service';
import { buildTimings, ExportTimings, flattenTimings, MeasuredTimings } from './shape-timings';

export const COVERAGE_NOTE =
  "This export reflects the collecting user's visibility on this endpoint; it makes no completeness claim.";

/** Which data sources have actually run this session. */
export interface ShapeDrains {
  /** The fast ?return=counts pass (orgs/apps/routes). */
  counts: boolean;
  /** The services counts pass — a separate, later fetch. */
  servicesCounts: boolean;
  orgs: boolean;
  spaces: boolean;
  apps: boolean;
}

export interface SessionTotals {
  orgs: number;
  spaces: number | null;
  apps: number;
  routes: number;
  serviceInstances: number;
  serviceOfferings: number;
  servicePlans: number;
  serviceBrokers: number;
}

export interface AgnosticExportInput {
  shape: SessionShape;
  sessionTotals: SessionTotals;
  drains: ShapeDrains;
  collectedAt: Date;
  measuredTotals?: MeasuredTotals;
  measuredEcosystem?: MeasuredEcosystem;
  measuredBindings?: MeasuredBindings;
  measuredEnvironment?: MeasuredEnvironment;
  measuredTimings?: MeasuredTimings;
  /** Operation → ms of the latest completed drain or measurement. */
  operationsMs?: Record<string, number>;
  measuredRoutes?: MeasuredRoutes;
  measuredLifecycle?: MeasuredLifecycle;
  /**
   * Quota tallies, built by the caller from the quota definitions and the
   * session's orgs and apps (see buildQuotaComposition): the export has no
   * entities of its own.
   */
  quotas?: Partial<QuotaComposition>;
  /**
   * The session's service instances, when the load ran and is complete: a
   * page-capped prefix would understate the heavy offerings, so callers pass
   * nothing then.
   */
  serviceInstances?: StServiceInstance[];
}

/** Flat so the comparison can line the facts up per side like any other row. */
export type ExportEnvironment = {
  cf_api_version?: string;
  /** Median of `api_latency_samples` sequential round trips through the console. */
  api_latency_median_ms?: number;
  api_latency_samples?: number;
};

export interface BindingRatios {
  bindings_per_app?: Distribution | null;
  bindings_per_service_instance?: Distribution | null;
}

/** The anonymous route composition: no domain name or route URL enters it. */
export type { ServiceDistributions };

export interface RouteComposition {
  distributions: { routes_per_domain: Distribution | null };
  composition: {
    domains_by_scope: Record<string, number>;
    routes_by_destination_count: Record<string, number>;
  };
}

export interface AgnosticExport {
  schema_version: 1;
  foundation_label: string;
  collected_at: string;
  coverage_note: string;
  totals: Record<string, number>;
  /** Present only when the environment measurement ran. */
  environment?: ExportEnvironment;
  /** Present when the cost baseline ran or any operation duration was recorded. */
  timings?: ExportTimings;
  distributions: BindingRatios & Partial<ServiceDistributions> & {
    spaces_per_org?: Distribution | null;
    apps_per_space?: Distribution | null;
    apps_per_org?: Distribution | null;
    routes_per_app?: Distribution | null;
    routes_per_domain?: Distribution | null;
    top_share: {
      spaces_in_largest_org?: TopShare | null;
      apps_in_largest_space?: TopShare | null;
      apps_in_largest_org?: TopShare | null;
    };
  };
  composition: {
    app_state?: Record<string, number>;
    apps_by_route_count?: Record<string, number>;
    domains_by_scope?: Record<string, number>;
    routes_by_destination_count?: Record<string, number>;
    lifecycle_by_type?: LifecycleComposition['lifecycle_by_type'];
    buildpack_selection?: LifecycleComposition['buildpack_selection'];
    buildpacks_used_by_apps?: LifecycleComposition['buildpacks_used_by_apps'];
    stacks_pinned_by_apps?: Record<string, number>;
    web_process_memory_mb?: Distribution | null;
    web_process_disk_mb?: Distribution | null;
    web_process_instances?: Distribution | null;
    stacks_defined?: string[];
    buildpacks_defined?: string[];
  } & Partial<QuotaComposition>;
}

/**
 * Entity counts in schema_version 1 naming, from whichever passes have run —
 * a count that never loaded is absent, never 0. Shared with the detail export
 * (#5702) so both files answer "how big is this foundation" identically.
 */
export const buildTotals = (
  sessionTotals: SessionTotals,
  drains: Pick<ShapeDrains, 'counts' | 'servicesCounts'>,
  measuredTotals?: MeasuredTotals
): Record<string, number> => {
  const totals: Record<string, number> = {};
  if (drains.counts) {
    totals['organizations'] = sessionTotals.orgs;
    totals['apps'] = sessionTotals.apps;
    totals['routes'] = sessionTotals.routes;
  }
  if (drains.servicesCounts) {
    // Combined managed + user-provided: the session count cannot split them.
    totals['service_instances'] = sessionTotals.serviceInstances;
    totals['service_offerings'] = sessionTotals.serviceOfferings;
    totals['service_plans'] = sessionTotals.servicePlans;
    totals['service_brokers'] = sessionTotals.serviceBrokers;
  }
  if (sessionTotals.spaces !== null) {
    totals['spaces'] = sessionTotals.spaces;
  }
  for (const [key, count] of Object.entries(measuredTotals?.counts ?? {})) {
    if (count !== null) {
      totals[key] = count;
    }
  }
  return totals;
};

/**
 * Bindings per app and per service instance, padded with the members that
 * hold none. A ratio needs its population count from a pass that ran, or it
 * would pad against a number that never loaded. Only app bindings are tallied.
 * Shared with the detail export.
 */
export const buildBindingRatios = (
  sessionTotals: SessionTotals,
  drains: Pick<ShapeDrains, 'counts' | 'servicesCounts'>,
  measured?: MeasuredBindings
): BindingRatios => {
  const ratios: BindingRatios = {};
  if (measured && drains.counts) {
    ratios.bindings_per_app = dist(measured.perApp, sessionTotals.apps);
  }
  if (measured && drains.servicesCounts) {
    ratios.bindings_per_service_instance = dist(measured.perInstance, sessionTotals.serviceInstances);
  }
  return ratios;
};

/** Routes per domain, domain scope and destination tallies; shared with the detail export. */
export const buildRouteComposition = (measured: MeasuredRoutes): RouteComposition => ({
  distributions: { routes_per_domain: dist(measured.domains.map(d => d.routes)) },
  composition: {
    domains_by_scope: {
      shared: measured.domains.filter(d => d.scope === 'shared').length,
      private: measured.domains.filter(d => d.scope === 'private').length,
    },
    routes_by_destination_count: { ...measured.byDestinations },
  },
});

/** Undefined when nothing was measured, so the key stays out of the file. */
export const buildEnvironment = (measured?: MeasuredEnvironment): ExportEnvironment | undefined => {
  if (!measured) {
    return undefined;
  }
  return {
    ...(measured.cfApiVersion && { cf_api_version: measured.cfApiVersion }),
    ...(measured.latency && {
      api_latency_median_ms: Math.round(measured.latency.medianMs),
      api_latency_samples: measured.latency.samples,
    }),
  };
};

export const buildAgnosticExport = (input: AgnosticExportInput): AgnosticExport => {
  const { shape, sessionTotals, drains, collectedAt, measuredTotals, measuredEcosystem } = input;
  const environment = buildEnvironment(input.measuredEnvironment);
  const timings = buildTimings(input.measuredTimings, input.operationsMs);

  const totals = buildTotals(sessionTotals, drains, measuredTotals);

  const distributions: AgnosticExport['distributions'] = {
    top_share: {},
    ...buildBindingRatios(sessionTotals, drains, input.measuredBindings),
  };
  const routeComposition = input.measuredRoutes && buildRouteComposition(input.measuredRoutes);
  Object.assign(distributions, routeComposition?.distributions);
  if (input.serviceInstances) {
    Object.assign(distributions, buildServiceDistributions(input.serviceInstances));
  }
  const d = shape.distributions;
  if (drains.orgs && drains.spaces) {
    distributions.spaces_per_org = d.spaces_per_org;
    distributions.top_share.spaces_in_largest_org = d.top_share.spaces_in_largest_org;
  }
  if (drains.spaces && drains.apps) {
    distributions.apps_per_space = d.apps_per_space;
    distributions.top_share.apps_in_largest_space = d.top_share.apps_in_largest_space;
  }
  if (drains.orgs && drains.apps) {
    distributions.apps_per_org = d.apps_per_org;
    distributions.top_share.apps_in_largest_org = d.top_share.apps_in_largest_org;
  }
  if (drains.apps) {
    distributions.routes_per_app = d.routes_per_app;
  }

  const composition: AgnosticExport['composition'] = {};
  if (drains.apps) {
    composition.app_state = shape.composition.app_state;
    composition.apps_by_route_count = shape.composition.apps_by_route_count;
    composition.stacks_pinned_by_apps = shape.composition.stacks_pinned_by_apps;
    composition.web_process_memory_mb = shape.composition.web_process_memory_mb;
    composition.web_process_disk_mb = shape.composition.web_process_disk_mb;
    composition.web_process_instances = shape.composition.web_process_instances;
  }
  if (measuredEcosystem) {
    composition.stacks_defined = measuredEcosystem.stacksDefined;
    composition.buildpacks_defined = measuredEcosystem.buildpacksDefined;
  }

  Object.assign(composition, routeComposition?.composition, input.quotas);
  if (input.measuredLifecycle) {
    // The defined list is what tells a custom buildpack (named by its URL) from a system one.
    Object.assign(composition, buildLifecycleComposition(input.measuredLifecycle.apps, measuredEcosystem?.buildpacksDefined));
  }

  return {
    schema_version: 1,
    foundation_label: '',
    collected_at: collectedAt.toISOString(),
    coverage_note: COVERAGE_NOTE,
    totals,
    ...(environment && { environment }),
    ...(timings && { timings }),
    distributions,
    composition,
  };
};

/** Distribution detector for walking export sections (null and share objects fail it). */
export const isDist = (value: unknown): value is Distribution =>
  !!value && typeof value === 'object' && 'hist' in (value as object);

export const exportMarkdown = (exported: AgnosticExport): string => {
  const lines: string[] = [
    '## Foundational shape (anonymous export)',
    '',
    `Collected: ${exported.collected_at}`,
    '',
    '| Entity | count |',
    '|---|---|',
  ];
  for (const [key, value] of Object.entries(exported.totals)) {
    lines.push(`| ${key} | ${value} |`);
  }

  if (exported.environment) {
    lines.push('', '| environment | value |', '|---|---|');
    for (const [key, value] of Object.entries(exported.environment)) {
      lines.push(`| ${key} | ${value} |`);
    }
  }

  if (exported.timings) {
    lines.push('', '| timing | value |', '|---|---|');
    for (const [key, value] of Object.entries(flattenTimings(exported.timings))) {
      lines.push(`| ${key} | ${value} |`);
    }
  }

  const distRows: [string, Distribution][] = [];
  for (const [key, value] of Object.entries(exported.distributions)) {
    if (isDist(value)) {
      distRows.push([key, value]);
    }
  }
  for (const [key, value] of Object.entries(exported.composition)) {
    if (isDist(value)) {
      distRows.push([key, value]);
    }
  }
  if (distRows.length) {
    lines.push('', '| metric | min | median | p90 | p99 | max | mean | zeros | n |', '|---|---|---|---|---|---|---|---|---|');
    for (const [key, dist] of distRows) {
      lines.push(
        `| ${key} | ${dist.min} | ${dist.median} | ${dist.p90} | ${dist.p99} | ${dist.max} | ${dist.mean} | ${dist.zeros} | ${dist.n} |`
      );
    }
  }

  const shares = Object.entries(exported.distributions.top_share).filter(([, share]) => !!share);
  if (shares.length) {
    lines.push('');
    for (const [key, share] of shares) {
      lines.push(`- ${key}: largest holds ${(share as TopShare).largest_holds} (${((share as TopShare).fraction * 100).toFixed(1)}%)`);
    }
  }

  lines.push('', `_${exported.coverage_note}_`);
  return lines.join('\n');
};
