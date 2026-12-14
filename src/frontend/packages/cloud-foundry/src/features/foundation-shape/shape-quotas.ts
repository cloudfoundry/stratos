/**
 * Quotas (GH #5702): how much of each org's memory quota is used, and which
 * quota definitions anything uses. Pure — the measurement service fetches the
 * definitions, and what each org and space is assigned comes from the
 * session's own drains (`quotaGuid` on both).
 *
 * Usage is not read from each org's usage summary (one request per org).
 * It is the memory of the session's started apps, memory x instances, which
 * is what a quota counts. An app the session could not see is not counted,
 * so the figure is a lower bound for a viewer who cannot see every app.
 */
import { StApp, StOrg, StOrgQuota, StSpace, StSpaceQuota } from '../../services/endpoint-data/stratos-types';
import { dist, Distribution } from './shape-stats';
import { orgLink } from './shape-rank';

/**
 * The name CF gives the quota a new org starts on. The API does not flag the
 * default, so "not the default" means "not named this".
 */
export const DEFAULT_QUOTA_NAME = 'default';

export interface OrgMemoryRow {
  guid: string;
  name: string;
  /** Empty when the org's quota is not among the measured definitions. */
  quotaName: string;
  usedMb: number;
  /** null for an unlimited quota and for an unknown one. */
  limitMb: number | null;
  /** Used over limit, whole percent; null without a limit. */
  pct: number | null;
  unlimited: boolean;
  link: string[];
}

export interface QuotaComposition {
  /** Used over limit per org; unlimited and unknown quotas are not in it. */
  org_memory_utilisation_pct: Distribution | null;
  orgs_by_memory_limit: { limited: number; unlimited: number };
  quota_definitions: {
    org_quotas_defined: number;
    org_quotas_in_use: number;
    space_quotas_defined: number;
    space_quotas_in_use: number;
  };
}

/** Memory x instances of started apps, per org. */
export const startedMemoryByOrg = (apps: StApp[]): Map<string, number> => {
  const used = new Map<string, number>();
  for (const a of apps) {
    if (a.orgGuid && a.state === 'STARTED') {
      used.set(a.orgGuid, (used.get(a.orgGuid) ?? 0) + (a.memory ?? 0) * a.instances);
    }
  }
  return used;
};

export const orgMemoryRows = (cfGuid: string, orgs: StOrg[], apps: StApp[], quotas: StOrgQuota[]): OrgMemoryRow[] => {
  const byGuid = new Map(quotas.map(q => [q.guid, q]));
  const used = startedMemoryByOrg(apps);
  return orgs.map(o => {
    const quota = byGuid.get(o.quotaGuid);
    const usedMb = used.get(o.guid) ?? 0;
    const limitMb = quota && quota.totalMemoryInMB >= 0 ? quota.totalMemoryInMB : null;
    return {
      guid: o.guid,
      name: o.name,
      quotaName: quota?.name ?? '',
      usedMb,
      limitMb,
      pct: limitMb ? Math.round((usedMb / limitMb) * 100) : null,
      unlimited: !!quota && quota.totalMemoryInMB < 0,
      link: orgLink(cfGuid, o.guid),
    };
  });
};

/** Most used first, ties by name; orgs without a limit are not ranked. */
export const orgsByUtilisation = (rows: OrgMemoryRow[]): OrgMemoryRow[] =>
  rows.filter(r => r.pct !== null).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0) || a.name.localeCompare(b.name));

/**
 * Without the apps there is no usage: only the definition counts come back,
 * so a missing drain is a missing key and never a zero.
 */
export const buildQuotaComposition = (
  orgs: StOrg[],
  apps: StApp[] | undefined,
  orgQuotas: StOrgQuota[],
  spaceQuotas: StSpaceQuota[]
): Partial<QuotaComposition> => {
  const rows = apps && orgMemoryRows('', orgs, apps, orgQuotas);
  return {
    ...(rows && {
      org_memory_utilisation_pct: dist(rows.flatMap(r => (r.pct === null ? [] : [r.pct]))),
      orgs_by_memory_limit: {
        limited: rows.filter(r => r.limitMb !== null).length,
        unlimited: rows.filter(r => r.unlimited).length,
      },
    }),
    quota_definitions: {
      org_quotas_defined: orgQuotas.length,
      org_quotas_in_use: orgQuotas.filter(q => q.organizationCount > 0).length,
      space_quotas_defined: spaceQuotas.length,
      space_quotas_in_use: spaceQuotas.filter(q => q.spaceCount > 0).length,
    },
  };
};

/** Limits as the export names them: null is unlimited. */
export interface QuotaDefinition {
  guid: string;
  name: string;
  total_memory_mb: number | null;
  instance_memory_mb: number | null;
  app_instances: number | null;
  service_instances: number | null;
  routes: number | null;
  /** Orgs (or spaces) on the quota; absent when the drain that says so has not run. */
  assigned?: { guid: string; name: string }[];
}

export type SpaceQuotaDefinition = QuotaDefinition & { space_count: number };

const limit = (value: number): number | null => (value < 0 ? null : value);

const definition = (q: StOrgQuota | StSpaceQuota): QuotaDefinition => ({
  guid: q.guid,
  name: q.name,
  total_memory_mb: limit(q.totalMemoryInMB),
  instance_memory_mb: limit(q.totalInstanceMemoryInMB),
  app_instances: limit(q.totalInstances),
  service_instances: limit(q.totalServiceInstances),
  routes: limit(q.totalRoutes),
});

const assignedTo = (items: { guid: string; name: string; quotaGuid?: string }[], quotaGuid: string) =>
  items.filter(i => i.quotaGuid === quotaGuid).map(({ guid, name }) => ({ guid, name }));

/** The named definitions, each with who it is assigned to. */
export const quotaDefinitions = (
  orgs: StOrg[],
  orgQuotas: StOrgQuota[],
  spaces: StSpace[] | undefined,
  spaceQuotas: StSpaceQuota[]
): { org_quotas: QuotaDefinition[]; space_quotas: SpaceQuotaDefinition[] } => ({
  org_quotas: orgQuotas.map(q => ({ ...definition(q), assigned: assignedTo(orgs, q.guid) })),
  space_quotas: spaceQuotas.map(q => ({
    ...definition(q),
    space_count: q.spaceCount,
    ...(spaces && { assigned: assignedTo(spaces, q.guid) }),
  })),
});
