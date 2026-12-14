import { describe, expect, it } from 'vitest';

import { StOrgQuota, StSpaceQuota } from '../../services/endpoint-data/stratos-types';
import { buildQuotaComposition, orgMemoryRows, quotaDefinitions } from './shape-quotas';
import { app, org, space } from './testing/entity-builders';

const orgQuota = (guid: string, name: string, totalMemoryInMB: number, organizationCount = 1): StOrgQuota => ({
  guid,
  name,
  totalMemoryInMB,
  totalInstanceMemoryInMB: -1,
  totalInstances: -1,
  totalAppTasks: -1,
  paidServicesAllowed: true,
  totalServiceInstances: 10,
  totalServiceKeys: -1,
  totalRoutes: 20,
  totalReservedPorts: -1,
  totalDomains: -1,
  organizationCount,
  cnsiGuid: 'cnsi-1',
  createdAt: '',
  updatedAt: '',
});

const spaceQuota = (guid: string, name: string, spaceCount: number): StSpaceQuota => ({
  guid,
  name,
  totalMemoryInMB: 2048,
  totalInstanceMemoryInMB: -1,
  totalInstances: -1,
  totalAppTasks: -1,
  paidServicesAllowed: true,
  totalServiceInstances: -1,
  totalServiceKeys: -1,
  totalRoutes: -1,
  totalReservedPorts: -1,
  organizationGuid: 'o1',
  spaceCount,
  cnsiGuid: 'cnsi-1',
  createdAt: '',
  updatedAt: '',
});

const quotas = [orgQuota('q-default', 'default', 10240), orgQuota('q-big', 'big', 4000), orgQuota('q-free', 'free', -1), orgQuota('q-idle', 'idle', 1000, 0)];
const orgs = [
  { ...org('o1'), quotaGuid: 'q-big' },
  { ...org('o2'), quotaGuid: 'q-free' },
  { ...org('o3'), quotaGuid: 'q-default' },
  { ...org('o4'), quotaGuid: 'gone' },
];
const apps = [
  app('a1', { orgGuid: 'o1', memory: 512, instances: 4 }),
  app('a2', { orgGuid: 'o1', memory: 1000, instances: 1, state: 'STOPPED' }),
  app('a3', { orgGuid: 'o2', memory: 256, instances: 2 }),
];

describe('orgMemoryRows', () => {
  const rows = orgMemoryRows('cf-1', orgs, apps, quotas);
  const byGuid = (guid: string) => rows.find(r => r.guid === guid);

  it('counts memory x instances of started apps against the quota limit', () => {
    expect(byGuid('o1')).toMatchObject({ quotaName: 'big', usedMb: 2048, limitMb: 4000, pct: 51 });
  });

  it('gives an unlimited quota a null limit and percentage but keeps the usage', () => {
    expect(byGuid('o2')).toMatchObject({ quotaName: 'free', usedMb: 512, limitMb: null, pct: null, unlimited: true });
  });

  it('reads an org whose quota is not in the list as unknown, not unlimited', () => {
    expect(byGuid('o4')).toMatchObject({ quotaName: '', usedMb: 0, limitMb: null, pct: null, unlimited: false });
  });

  it('links each row to its org', () => {
    expect(byGuid('o3')?.link).toEqual(['/cloud-foundry', 'cf-1', 'organizations', 'o3']);
  });
});

describe('buildQuotaComposition', () => {
  const c = buildQuotaComposition(orgs, apps, quotas, [spaceQuota('sq1', 'sq', 2), spaceQuota('sq2', 'unused', 0)]);

  it('summarises utilisation over limited orgs only', () => {
    expect(c.org_memory_utilisation_pct?.n).toBe(2);
    expect(c.org_memory_utilisation_pct?.max).toBe(51);
    expect(c.org_memory_utilisation_pct?.zeros).toBe(1);
  });

  it('counts orgs on limited and unlimited memory, leaving unknown quotas out', () => {
    expect(c.orgs_by_memory_limit).toEqual({ limited: 2, unlimited: 1 });
  });

  it('counts quota definitions defined against in use', () => {
    expect(c.quota_definitions).toEqual({
      org_quotas_defined: 4,
      org_quotas_in_use: 3,
      space_quotas_defined: 2,
      space_quotas_in_use: 1,
    });
  });

  it('has only the definition counts without the apps', () => {
    expect(Object.keys(buildQuotaComposition(orgs, undefined, quotas, []))).toEqual(['quota_definitions']);
  });

  it('has no utilisation distribution when no org has a limit', () => {
    expect(buildQuotaComposition([orgs[1]], apps, quotas, []).org_memory_utilisation_pct).toBeNull();
  });
});

describe('quotaDefinitions', () => {
  it('names each quota with its limits and the orgs it is assigned to', () => {
    const defs = quotaDefinitions(orgs, quotas, undefined, [spaceQuota('sq1', 'sq', 2)]);
    expect(defs.org_quotas.find(q => q.name === 'big')).toEqual({
      guid: 'q-big',
      name: 'big',
      total_memory_mb: 4000,
      instance_memory_mb: null,
      app_instances: null,
      service_instances: 10,
      routes: 20,
      assigned: [{ guid: 'o1', name: 'org-o1' }],
    });
    expect(defs.org_quotas.find(q => q.name === 'free')?.total_memory_mb).toBeNull();
    expect(defs.space_quotas[0]).toMatchObject({ name: 'sq', space_count: 2 });
    expect(defs.space_quotas[0].assigned).toBeUndefined();
  });

  it('names the spaces a space quota is assigned to when the spaces drain ran', () => {
    const spaces = [{ ...space('s1', 'o1'), quotaGuid: 'sq1' }, space('s2', 'o1')];
    const defs = quotaDefinitions(orgs, quotas, spaces, [spaceQuota('sq1', 'sq', 1)]);
    expect(defs.space_quotas[0].assigned).toEqual([{ guid: 's1', name: 'space-s1' }]);
  });
});
