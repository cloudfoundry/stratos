import { describe, expect, it } from 'vitest';

import { buildDetailExport, DETAIL_COVERAGE_NOTE, DetailExportInput, SERVICES_PAGE_CAP, serviceInstancesTruncated } from './detail-export';
import { StOrgQuota } from '../../services/endpoint-data/stratos-types';
import { app, binding, org, serviceInstance, space } from './testing/entity-builders';

const fetched = new Date('2026-08-10T10:00:00Z');

const baseInput = (overrides: Partial<DetailExportInput> = {}): DetailExportInput => ({
  endpoint: { guid: 'cf-1', name: 'My Cloud Foundry' },
  entities: {
    orgs: [org('o1')],
    spaces: [space('s1', 'o1')],
    apps: [app('a1', { spaceGuid: 's1', orgGuid: 'o1' })],
  },
  sessionTotals: {
    orgs: 1, spaces: 1, apps: 1, routes: 2,
    serviceInstances: 3, serviceOfferings: 4, servicePlans: 5, serviceBrokers: 1,
  },
  drains: { counts: true, servicesCounts: true, orgs: true, spaces: true, apps: true },
  drainStamps: { orgs: fetched, spaces: fetched, apps: null },
  collectedAt: new Date('2026-08-10T11:00:00Z'),
  ...overrides,
});

describe('buildDetailExport', () => {
  it('says in the file itself that it carries named data', () => {
    const exported = buildDetailExport(baseInput());
    expect(exported.mode).toBe('detail');
    expect(exported.schema_version).toBe(1);
    expect(exported.coverage_note).toBe(DETAIL_COVERAGE_NOTE);
    expect(exported.endpoint).toEqual({ guid: 'cf-1', name: 'My Cloud Foundry' });
    expect(exported.organizations[0].spaces?.[0].apps?.[0].name).toBe('app-a1');
  });

  it('records when each drain ran, and that an un-run one did not', () => {
    const exported = buildDetailExport(baseInput());
    expect(exported.drains).toEqual({
      orgs: '2026-08-10T10:00:00.000Z',
      spaces: '2026-08-10T10:00:00.000Z',
      apps: null,
    });
    expect(exported.drains).not.toHaveProperty('roles');
  });

  it('stamps the roles drain only when the measure ran', () => {
    const exported = buildDetailExport(baseInput({ rolesFetchedAt: fetched }));
    expect(exported.drains['roles']).toBe('2026-08-10T10:00:00.000Z');
  });

  it('carries the route composition with the domains and multi-destination routes named', () => {
    const exported = buildDetailExport(baseInput({
      measuredRoutes: {
        domains: [{ guid: 'd1', name: 'apps.example.com', scope: 'shared', routes: 3 }],
        multiDestination: [{ guid: 'r4', url: 'r4.example.com', destinations: 3 }],
        byDestinations: { '0': 0, '1': 2, '2+': 1 },
        routeCount: 3,
        fetchedAt: fetched,
      },
    }));
    expect(exported.distributions?.routes_per_domain).toMatchObject({ n: 1, sum: 3 });
    expect(exported.composition).toEqual({
      domains_by_scope: { shared: 1, private: 0 },
      routes_by_destination_count: { '0': 0, '1': 2, '2+': 1 },
    });
    expect(exported.domains).toEqual([{ guid: 'd1', name: 'apps.example.com', scope: 'shared', routes: 3 }]);
    expect(exported.multi_destination_routes).toEqual([{ guid: 'r4', url: 'r4.example.com', destinations: 3 }]);
  });

  it('names each app\'s lifecycle and carries the anonymous tallies', () => {
    const exported = buildDetailExport(baseInput({
      measuredLifecycle: {
        apps: [
          { guid: 'a1', type: 'buildpack', pinned: true, stack: 'cflinuxfs4', buildpacks: [{ name: 'ruby_buildpack', detectOutput: 'ruby' }] },
          { guid: 'gone', type: 'docker', pinned: false, buildpacks: [] },
        ],
        fetchedAt: fetched,
      },
    }));
    expect(exported.app_lifecycle).toEqual([
      { guid: 'a1', name: 'app-a1', type: 'buildpack', buildpacks: ['ruby_buildpack'], stack: 'cflinuxfs4', pinned: true },
      { guid: 'gone', type: 'docker', buildpacks: [], pinned: false },
    ]);
    expect(exported.composition?.lifecycle_by_type).toEqual({ buildpack: 1, docker: 1, cnb: 0 });
    expect(exported.composition?.buildpack_selection).toEqual({ pinned: 1, detected: 0 });
  });

  describe('quotas and user kinds', () => {
    const quota = (guid: string, name: string, totalMemoryInMB: number, organizationCount = 1) =>
      ({ guid, name, totalMemoryInMB, totalInstanceMemoryInMB: -1, totalInstances: -1, totalServiceInstances: -1, totalRoutes: -1, organizationCount }) as StOrgQuota;
    const measuredQuotas = { orgQuotas: [quota('q1', 'big', 1000)], spaceQuotas: [], fetchedAt: fetched };
    const withQuota = {
      orgs: [{ ...org('o1'), quotaGuid: 'q1' }],
      spaces: [space('s1', 'o1')],
      apps: [app('a1', { spaceGuid: 's1', orgGuid: 'o1', memory: 256, instances: 2 })],
    };

    it('names each org\'s quota, usage and limit, and each definition with its orgs', () => {
      const exported = buildDetailExport(baseInput({ entities: withQuota, measuredQuotas }));
      expect(exported.quotas?.org_memory).toEqual([
        { guid: 'o1', name: 'org-o1', quota: 'big', used_mb: 512, limit_mb: 1000, pct: 51 },
      ]);
      expect(exported.quotas?.org_quotas[0]).toMatchObject({ name: 'big', assigned: [{ guid: 'o1', name: 'org-o1' }] });
      expect(exported.composition?.quota_definitions?.org_quotas_defined).toBe(1);
      expect(exported.drains['quotas']).toBe(fetched.toISOString());
    });

    it('leaves the usage rows out when the apps drain has not run', () => {
      const { apps: _apps, ...noApps } = withQuota;
      const exported = buildDetailExport(baseInput({ entities: noApps, measuredQuotas }));
      expect(exported.quotas).not.toHaveProperty('org_memory');
      expect(exported.composition).not.toHaveProperty('org_memory_utilisation_pct');
    });

    it('carries the user kind counts and says they come from the CF API', () => {
      const exported = buildDetailExport(baseInput({
        measuredUserKinds: { kinds: { individual: 5, client_credentials: 2, system: 1, unknown: 0 }, total: 8, fetchedAt: fetched },
      }));
      expect(exported.user_kinds).toEqual({
        source: 'CF API (UAA not read)',
        total: 8,
        individual: 5,
        client_credentials: 2,
        system: 1,
        unknown: 0,
      });
      expect(exported.drains['user_kinds']).toBe(fetched.toISOString());
    });

    it('omits both until measured', () => {
      const exported = buildDetailExport(baseInput());
      expect(exported).not.toHaveProperty('quotas');
      expect(exported).not.toHaveProperty('user_kinds');
    });
  });

  it('omits the lifecycle keys until the lifecycle measurement ran', () => {
    expect(buildDetailExport(baseInput())).not.toHaveProperty('app_lifecycle');
  });

  it('omits the route keys until the routes measurement ran', () => {
    const exported = buildDetailExport(baseInput());
    expect(exported).not.toHaveProperty('composition');
    expect(exported).not.toHaveProperty('domains');
    expect(exported).not.toHaveProperty('multi_destination_routes');
  });

  it('carries instances per offering and plan once the service instances are complete', () => {
    const plan = { guid: 'p1', name: 'small', serviceOffering: { guid: 'o1', name: 'mysql' } };
    const instances = [1, 2, 3].map(n => serviceInstance(`si${n}`, 's1', { servicePlan: plan }));
    const exported = buildDetailExport(
      baseInput({ entities: { orgs: [org('o1')], spaces: [space('s1', 'o1')], serviceInstances: instances } })
    );
    expect(exported.distributions?.service_instances_per_offering).toMatchObject({ n: 1, sum: 3 });
    expect(exported.distributions?.service_instances_per_plan).toMatchObject({ n: 1, sum: 3 });
  });

  it('leaves them out while the instance list is a page-capped prefix', () => {
    const exported = buildDetailExport(
      baseInput({ entities: { orgs: [org('o1')], spaces: [space('s1', 'o1')], serviceInstances: [serviceInstance('si1', 's1')] } })
    );
    expect(exported.distributions?.service_instances_per_plan).toBeUndefined();
  });

  it('names service instances as truncated when fewer arrived than the count', () => {
    const exported = buildDetailExport(
      baseInput({
        entities: { orgs: [org('o1')], spaces: [space('s1', 'o1')], serviceInstances: [serviceInstance('si1', 's1')] },
      })
    );
    // 1 loaded against a session count of 3.
    expect(exported.truncated).toEqual(['service_instances']);
  });

  it('names bindings as truncated when the drain came back a full page', () => {
    const bindings = Array.from({ length: SERVICES_PAGE_CAP }, (_, i) => binding(`b${i}`, 'a1', 'si1'));
    const exported = buildDetailExport(
      baseInput({
        entities: { orgs: [org('o1')], spaces: [space('s1', 'o1')], apps: [app('a1', { spaceGuid: 's1' })], bindings },
        sessionTotals: {
          orgs: 1, spaces: 1, apps: 1, routes: 2,
          serviceInstances: 0, serviceOfferings: 0, servicePlans: 0, serviceBrokers: 0,
        },
      })
    );
    expect(exported.truncated).toEqual(['service_bindings']);
  });

  it('omits the truncated key when nothing is capped', () => {
    const exported = buildDetailExport(baseInput());
    expect(exported).not.toHaveProperty('truncated');
  });

  it('carries the same totals the anonymous export publishes', () => {
    const exported = buildDetailExport(baseInput());
    expect(exported.totals).toEqual({
      organizations: 1,
      apps: 1,
      routes: 2,
      spaces: 1,
      service_instances: 3,
      service_offerings: 4,
      service_plans: 5,
      service_brokers: 1,
    });
  });

  it('leaves counts out entirely when their pass never ran', () => {
    const exported = buildDetailExport(
      baseInput({ drains: { counts: false, servicesCounts: false, orgs: true, spaces: true, apps: true } })
    );
    expect(exported.totals).toEqual({ spaces: 1 });
  });
});

describe('buildDetailExport environment and ratios', () => {
  it('carries the same environment and binding ratios as the anonymous export', () => {
    const exported = buildDetailExport(
      baseInput({
        measuredEnvironment: { cfApiVersion: '3.199.0', latency: { medianMs: 40, samples: 5 }, fetchedAt: fetched },
        measuredBindings: { total: 2, perApp: [2], perInstance: [1, 1], fetchedAt: fetched },
      })
    );
    expect(exported.environment).toEqual({ cf_api_version: '3.199.0', api_latency_median_ms: 40, api_latency_samples: 5 });
    expect(exported.distributions?.bindings_per_app).toMatchObject({ n: 1, sum: 2 });
    expect(exported.distributions?.bindings_per_service_instance).toMatchObject({ n: 3, zeros: 1 });
  });

  it('leaves both out when nothing was measured', () => {
    const exported = buildDetailExport(baseInput());
    expect(exported).not.toHaveProperty('environment');
    expect(exported).not.toHaveProperty('distributions');
  });
});

describe('serviceInstancesTruncated', () => {
  it('is true when fewer instances loaded than the session counted', () => {
    expect(serviceInstancesTruncated(1, 3)).toBe(true);
  });

  it('is false when the load reached the counted total', () => {
    expect(serviceInstancesTruncated(3, 3)).toBe(false);
  });
});

describe('buildDetailExport timings', () => {
  it('carries the same timings block as the anonymous export', () => {
    const exported = buildDetailExport(
      baseInput({
        measuredTimings: {
          samples: 5,
          fetchedAt: fetched,
          resources: { apps: { scope: 'first_page', raw: { ms: 100 }, native: { ms: 900 } } },
        },
        operationsMs: { orgs_drain: 12 },
      })
    );
    expect(exported.timings).toMatchObject({ samples: 5, operations_ms: { orgs_drain: 12 } });
    expect(buildDetailExport(baseInput())).not.toHaveProperty('timings');
  });
});
