import { describe, expect, it } from 'vitest';

import { StServiceInstance } from '../../services/endpoint-data/stratos-types';
import { buildServiceDistributions, serviceBoards, serviceUsage } from './shape-services';
import { serviceInstance } from './testing/entity-builders';

const managed = (guid: string, offering: string, plan: string): StServiceInstance =>
  serviceInstance(guid, 's1', {
    servicePlan: { guid: `plan-${offering}-${plan}`, name: plan, serviceOffering: { guid: `off-${offering}`, name: offering } },
  });

const INSTANCES = [
  managed('i1', 'mysql', 'small'),
  managed('i2', 'mysql', 'small'),
  managed('i3', 'mysql', 'large'),
  managed('i4', 'redis', 'small'),
  serviceInstance('i5', 's1', { type: 'user-provided' }),
];

describe('serviceUsage', () => {
  const usage = serviceUsage(INSTANCES);

  it('counts instances per consumed offering and per plan, managed instances only', () => {
    expect(usage.offerings.map(o => [o.name, o.instances])).toEqual([['mysql', 3], ['redis', 1]]);
    expect(usage.plans.map(p => [p.name, p.instances])).toEqual([['mysql / small', 2], ['mysql / large', 1], ['redis / small', 1]]);
  });

  it('keeps plans of the same name under different offerings apart', () => {
    expect(new Set(usage.plans.map(p => p.guid)).size).toBe(3);
  });
});

describe('buildServiceDistributions', () => {
  it('summarises instances per consumed offering and plan without any name', () => {
    const d = buildServiceDistributions(INSTANCES);
    expect(d.service_instances_per_offering).toMatchObject({ n: 2, sum: 4, max: 3 });
    expect(d.service_instances_per_plan).toMatchObject({ n: 3, sum: 4, max: 2 });
    expect(JSON.stringify(d)).not.toContain('mysql');
  });

  it('is null when no instance is managed', () => {
    const d = buildServiceDistributions([serviceInstance('i5', 's1', { type: 'user-provided' })]);
    expect(d).toEqual({ service_instances_per_offering: null, service_instances_per_plan: null });
  });
});

describe('serviceBoards', () => {
  it('ranks offerings and plans by instances, linked to the endpoint services tab', () => {
    const boards = serviceBoards('cf-1', INSTANCES);
    expect(boards.offerings.map(r => [r.name, r.value])).toEqual([['mysql', 3], ['redis', 1]]);
    expect(boards.plans[0]).toMatchObject({ name: 'mysql / small', value: 2, link: ['/cloud-foundry', 'cf-1', 'services'] });
  });
});
