import { describe, expect, it } from 'vitest';

import { computeSessionShape } from './session-shape';
import { buildAgnosticExport, COVERAGE_NOTE, exportMarkdown } from './shape-export';
import { dist } from './shape-stats';
import { app, org, serviceInstance, space } from './testing/entity-builders';

const ORGS = [org('o1'), org('o2')];
const SPACES = [space('s1', 'o1')];
const APPS = [
  app('a1', { spaceGuid: 's1', orgGuid: 'o1', memory: 256, diskQuota: 1024, stackName: 'cflinuxfs4' }),
];

const SESSION_TOTALS = {
  orgs: 2,
  spaces: 1 as number | null,
  apps: 1,
  routes: 5,
  serviceInstances: 3,
  serviceOfferings: 4,
  servicePlans: 6,
  serviceBrokers: 1,
};

const ALL_DRAINS = { counts: true, servicesCounts: true, orgs: true, spaces: true, apps: true };

const baseInput = () => ({
  shape: computeSessionShape(ORGS, SPACES, APPS),
  sessionTotals: SESSION_TOTALS,
  drains: ALL_DRAINS,
  collectedAt: new Date('2026-08-01T12:00:00Z'),
});

describe('buildAgnosticExport', () => {
  it('emits the schema_version 1 envelope with the standing coverage note', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.schema_version).toBe(1);
    expect(exported.collected_at).toBe('2026-08-01T12:00:00.000Z');
    expect(exported.coverage_note).toBe(COVERAGE_NOTE);
    expect(exported.foundation_label).toBe('');
  });

  it('maps session totals to schema names, service instances stated as combined', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.totals).toEqual({
      organizations: 2,
      spaces: 1,
      apps: 1,
      routes: 5,
      service_instances: 3,
      service_offerings: 4,
      service_plans: 6,
      service_brokers: 1,
    });
  });

  it('carries the session distributions and top-share', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.distributions.spaces_per_org).toMatchObject({ n: 2, sum: 1, zeros: 1 });
    expect(exported.distributions.top_share.apps_in_largest_space).toEqual({ largest_holds: 1, fraction: 1 });
    expect(exported.composition.stacks_pinned_by_apps).toEqual({ cflinuxfs4: 1 });
    expect(exported.composition.apps_by_route_count).toEqual({ '0': 1, '1': 0, '2+': 0 });
    expect(exported.composition.web_process_memory_mb).toMatchObject({ n: 1, sum: 256 });
  });

  it('omits everything a never-run drain would misstate', () => {
    const input = baseInput();
    input.drains = { counts: true, servicesCounts: false, orgs: true, spaces: false, apps: false };
    input.sessionTotals = { ...SESSION_TOTALS, spaces: null };
    const exported = buildAgnosticExport(input);
    // spaces total needs the spaces drain; apps/routes come from fast counts
    expect(exported.totals).not.toHaveProperty('spaces');
    expect(exported.totals.apps).toBe(1);
    expect(exported.totals.organizations).toBe(2);
    // service counts arrive in their own later fetch, which never ran here
    expect(exported.totals).not.toHaveProperty('service_instances');
    expect(exported.totals).not.toHaveProperty('service_brokers');
    // every distribution touching an un-drained population is omitted
    expect(exported.distributions).not.toHaveProperty('spaces_per_org');
    expect(exported.distributions).not.toHaveProperty('apps_per_space');
    expect(exported.distributions).not.toHaveProperty('apps_per_org');
    expect(exported.distributions).not.toHaveProperty('routes_per_app');
    expect(exported.composition).not.toHaveProperty('app_state');
    expect(exported.composition).not.toHaveProperty('apps_by_route_count');
    expect(exported.composition).not.toHaveProperty('web_process_memory_mb');
  });

  it('records a drained-but-empty distribution as null, distinct from omission', () => {
    const input = baseInput();
    input.shape = computeSessionShape(ORGS, SPACES, []);
    input.sessionTotals = { ...SESSION_TOTALS, apps: 0 };
    const exported = buildAgnosticExport(input);
    expect(exported.distributions).toHaveProperty('routes_per_app');
    expect(exported.distributions.routes_per_app).toBeNull();
  });

  it('merges measured ecosystem totals, skipping failed probes', () => {
    const input = {
      ...baseInput(),
      measuredTotals: {
        counts: { buildpacks: 24, stacks: 2, security_groups: null, users: 14 },
        fetchedAt: new Date(),
      },
    };
    const exported = buildAgnosticExport(input);
    expect(exported.totals.buildpacks).toBe(24);
    expect(exported.totals.users).toBe(14);
    expect(exported.totals).not.toHaveProperty('security_groups');
  });

  it('includes definition lists only when measured', () => {
    expect(buildAgnosticExport(baseInput()).composition).not.toHaveProperty('stacks_defined');
    const input = {
      ...baseInput(),
      measuredEcosystem: {
        stacksDefined: ['cflinuxfs4', 'cflinuxfs3'],
        buildpacksDefined: ['ruby_buildpack', 'ruby_buildpack'],
        fetchedAt: new Date(),
      },
    };
    const exported = buildAgnosticExport(input);
    expect(exported.composition.stacks_defined).toEqual(['cflinuxfs4', 'cflinuxfs3']);
    expect(exported.composition.buildpacks_defined).toEqual(['ruby_buildpack', 'ruby_buildpack']);
  });
});


const MEASURED_ROUTES = {
  domains: [
    { guid: 'd1', name: 'apps.example.com', scope: 'shared' as const, routes: 3 },
    { guid: 'd2', name: 'corp.example.com', scope: 'private' as const, routes: 1 },
    { guid: 'd3', name: 'idle.example.com', scope: 'shared' as const, routes: 0 },
  ],
  multiDestination: [{ guid: 'r4', url: 'r4.example.com', destinations: 3 }],
  byDestinations: { '0': 1, '1': 2, '2+': 1 },
  routeCount: 4,
  fetchedAt: new Date('2026-08-01T11:00:00Z'),
};

describe('route composition', () => {
  it('carries routes per domain, domain scope and destination tallies, without any domain name', () => {
    const exported = buildAgnosticExport({ ...baseInput(), measuredRoutes: MEASURED_ROUTES });
    expect(exported.distributions.routes_per_domain).toMatchObject({ n: 3, sum: 4, zeros: 1, max: 3 });
    expect(exported.composition.domains_by_scope).toEqual({ shared: 2, private: 1 });
    expect(exported.composition.routes_by_destination_count).toEqual({ '0': 1, '1': 2, '2+': 1 });
    expect(JSON.stringify(exported)).not.toContain('example.com');
  });

  it('is absent until the routes measurement ran', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.distributions).not.toHaveProperty('routes_per_domain');
    expect(exported.composition).not.toHaveProperty('domains_by_scope');
    expect(exported.composition).not.toHaveProperty('routes_by_destination_count');
  });
});

describe('service composition', () => {
  const plan = (offering: string, name: string) => ({
    guid: `${offering}-${name}`, name, serviceOffering: { guid: offering, name: offering },
  });
  const instances = [
    serviceInstance('i1', 's1', { servicePlan: plan('mysql', 'small') }),
    serviceInstance('i2', 's1', { servicePlan: plan('mysql', 'small') }),
    serviceInstance('i3', 's1', { servicePlan: plan('redis', 'small') }),
  ];

  it('exports instances per consumed offering and plan, with no offering or plan name', () => {
    const exported = buildAgnosticExport({ ...baseInput(), serviceInstances: instances });
    expect(exported.distributions.service_instances_per_offering).toMatchObject({ n: 2, sum: 3, max: 2 });
    expect(exported.distributions.service_instances_per_plan).toMatchObject({ n: 2, sum: 3, max: 2 });
    expect(JSON.stringify(exported)).not.toContain('mysql');
  });

  it('is absent when the service instances were not loaded', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.distributions).not.toHaveProperty('service_instances_per_offering');
    expect(exported.distributions).not.toHaveProperty('service_instances_per_plan');
  });
});

describe('environment and binding ratios', () => {
  const bindings = { total: 3, perApp: [2, 1], perInstance: [3], fetchedAt: new Date() };

  it('carries the measured environment, with the latency stated as median and sample count', () => {
    const exported = buildAgnosticExport({
      ...baseInput(),
      measuredEnvironment: {
        cfApiVersion: '3.199.0',
        latency: { medianMs: 41.6, samples: 5 },
        fetchedAt: new Date(),
      },
    });
    expect(exported.environment).toEqual({
      cf_api_version: '3.199.0',
      api_latency_median_ms: 42,
      api_latency_samples: 5,
    });
  });

  it('leaves environment out when it was never measured, and latency out when it failed', () => {
    expect(buildAgnosticExport(baseInput())).not.toHaveProperty('environment');
    const exported = buildAgnosticExport({
      ...baseInput(),
      measuredEnvironment: { cfApiVersion: '3.199.0', fetchedAt: new Date() },
    });
    expect(exported.environment).toEqual({ cf_api_version: '3.199.0' });
  });

  it('pads bindings per app and per instance with the unbound population', () => {
    const exported = buildAgnosticExport({
      ...baseInput(),
      sessionTotals: { ...SESSION_TOTALS, apps: 4, serviceInstances: 3 },
      measuredBindings: bindings,
    });
    expect(exported.distributions.bindings_per_app).toMatchObject({ n: 4, sum: 3, zeros: 2, max: 2 });
    expect(exported.distributions.bindings_per_service_instance).toMatchObject({ n: 3, sum: 3, zeros: 2, max: 3 });
  });

  it('omits a ratio whose population count never loaded', () => {
    const exported = buildAgnosticExport({
      ...baseInput(),
      drains: { ...ALL_DRAINS, counts: false },
      measuredBindings: bindings,
    });
    expect(exported.distributions).not.toHaveProperty('bindings_per_app');
    expect(exported.distributions).toHaveProperty('bindings_per_service_instance');
  });

  it('puts the new totals through from the measured probes', () => {
    const exported = buildAgnosticExport({
      ...baseInput(),
      measuredTotals: {
        counts: { service_instances_managed: 2, service_instances_user_provided: 1, isolation_segments: 3, service_credential_bindings: 9 },
        fetchedAt: new Date(),
      },
    });
    expect(exported.totals).toMatchObject({
      service_instances_managed: 2,
      service_instances_user_provided: 1,
      isolation_segments: 3,
      service_credential_bindings: 9,
    });
  });

  it('lists the environment in the markdown', () => {
    const markdown = exportMarkdown(
      buildAgnosticExport({
        ...baseInput(),
        measuredEnvironment: { cfApiVersion: '3.199.0', latency: { medianMs: 40, samples: 5 }, fetchedAt: new Date() },
      })
    );
    expect(markdown).toContain('| cf_api_version | 3.199.0 |');
    expect(markdown).toContain('| api_latency_median_ms | 40 |');
  });
});

describe('exportMarkdown', () => {
  it('renders totals and distribution tables with the coverage note', () => {
    const markdown = exportMarkdown(buildAgnosticExport(baseInput()));
    expect(markdown).toContain('| organizations | 2 |');
    expect(markdown).toContain('| metric | min | median | p90 | p99 | max | mean | zeros | n |');
    expect(markdown).toContain('| spaces_per_org | 0 | 0.5 | 1 | 1 | 1 | 0.5 | 1 | 2 |');
    expect(markdown).toContain(COVERAGE_NOTE);
  });
});

describe('app lifecycle composition', () => {
  const MEASURED_LIFECYCLE = {
    apps: [
      { guid: 'a1', type: 'buildpack', pinned: true, stack: 'cflinuxfs4', buildpacks: [{ name: 'ruby_buildpack' }] },
      { guid: 'a2', type: 'buildpack', pinned: false, stack: 'cflinuxfs4', buildpacks: [{ name: 'https://git.example.com/bp.git' }] },
      { guid: 'a3', type: 'docker', pinned: false, buildpacks: [] },
    ],
    fetchedAt: new Date('2026-08-01T11:00:00Z'),
  };
  const ecosystem = { stacksDefined: [], buildpacksDefined: ['ruby_buildpack'], fetchedAt: new Date() };

  it('carries the type split, pinned vs detected and apps per defined buildpack, with no custom buildpack URL', () => {
    const exported = buildAgnosticExport({ ...baseInput(), measuredLifecycle: MEASURED_LIFECYCLE, measuredEcosystem: ecosystem });
    expect(exported.composition.lifecycle_by_type).toEqual({ buildpack: 2, docker: 1, cnb: 0 });
    expect(exported.composition.buildpack_selection).toEqual({ pinned: 1, detected: 1 });
    expect(exported.composition.buildpacks_used_by_apps).toEqual({ ruby_buildpack: 1, '(other)': 1 });
    expect(JSON.stringify(exported)).not.toContain('git.example.com');
  });

  it('is absent until the lifecycle measurement ran', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.composition).not.toHaveProperty('lifecycle_by_type');
    expect(exported.composition).not.toHaveProperty('buildpacks_used_by_apps');
  });
});

describe('quota composition', () => {
  const quotas = {
    org_memory_utilisation_pct: dist([0, 50, 80]),
    orgs_by_memory_limit: { limited: 3, unlimited: 1 },
    quota_definitions: { org_quotas_defined: 4, org_quotas_in_use: 3, space_quotas_defined: 1, space_quotas_in_use: 1 },
  };

  it('carries the utilisation distribution and the quota tallies, none of them named', () => {
    const exported = buildAgnosticExport({ ...baseInput(), quotas });
    expect(exported.composition.org_memory_utilisation_pct?.max).toBe(80);
    expect(exported.composition.orgs_by_memory_limit).toEqual({ limited: 3, unlimited: 1 });
    expect(exported.composition.quota_definitions?.org_quotas_in_use).toBe(3);
  });

  it('is absent until the quotas measurement ran', () => {
    const exported = buildAgnosticExport(baseInput());
    expect(exported.composition).not.toHaveProperty('quota_definitions');
    expect(exported.composition).not.toHaveProperty('org_memory_utilisation_pct');
  });
});

describe('timings', () => {
  const timings = {
    samples: 5,
    cspNonce: false,
    fetchedAt: new Date(),
    resources: { apps: { scope: 'first_page' as const, raw: { ms: 100 }, native: { ms: 900 } } },
  };

  it('carries the cost baseline and the operation durations, and leaves the key out when there are none', () => {
    expect(buildAgnosticExport(baseInput())).not.toHaveProperty('timings');
    const exported = buildAgnosticExport({ ...baseInput(), measuredTimings: timings, operationsMs: { apps_drain: 51.4 } });
    expect(exported.timings).toEqual({
      samples: 5,
      csp_nonce: false,
      resources: { apps: { scope: 'first_page', method: 'wall-clock', raw_ms: 100, native_ms: 900 } },
      operations_ms: { apps_drain: 51 },
    });
  });

  it('lists the timings in the markdown', () => {
    const markdown = exportMarkdown(buildAgnosticExport({ ...baseInput(), measuredTimings: timings }));
    expect(markdown).toContain('| apps_raw_ms | 100 |');
    expect(markdown).toContain('| csp_nonce | false |');
  });
});
