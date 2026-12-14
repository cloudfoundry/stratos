import { describe, expect, it } from 'vitest';

import { deadWeight } from './shape-dead-weight';
import { StOrgQuota } from '../../services/endpoint-data/stratos-types';
import { app, org, serviceInstance, space, user } from './testing/entity-builders';

const orgs = [org('o1'), org('o2'), org('o3')];
const spaces = [space('s1', 'o1'), space('s2', 'o1'), space('s3', 'o2')];
const apps = [
  app('a1', { spaceGuid: 's1', orgGuid: 'o1', routes: [{ guid: 'r1', url: 'a1.example.com' }] }),
  app('a2', { spaceGuid: 's1', orgGuid: 'o1' }),
];
const base = { cfGuid: 'cf-1', orgs, spaces, apps };

describe('deadWeight', () => {
  it('lists orgs with no spaces', () => {
    const rows = deadWeight(base).orgsNoSpaces;
    expect(rows?.map(r => r.guid)).toEqual(['o3']);
    expect(rows?.[0]).toMatchObject({ name: 'org-o3', why: 'no spaces', link: ['/cloud-foundry', 'cf-1', 'organizations', 'o3'] });
  });

  it('lists orgs with no apps, counting an app whose org is only known through its space', () => {
    const viaSpace = [...apps, app('a3', { spaceGuid: 's3' })];
    expect(deadWeight({ ...base, apps: viaSpace }).orgsNoApps?.map(r => r.guid)).toEqual(['o3']);
    expect(deadWeight(base).orgsNoApps?.map(r => r.guid)).toEqual(['o2', 'o3']);
  });

  it('lists apps with no routes, linked to the app', () => {
    const rows = deadWeight(base).appsNoRoutes;
    expect(rows?.map(r => r.guid)).toEqual(['a2']);
    expect(rows?.[0].link).toEqual(['/applications', 'cf-1', 'a2']);
  });

  it('lists orgs with no users (an org or space role counts), and is null until roles are measured', () => {
    expect(deadWeight(base).orgsNoUsers).toBeNull();
    const users = [user('alice', { orgRoles: [{ orgGuid: 'o1', roles: ['manager'] }] }), user('bob', { spaceRoles: [{ orgGuid: 'o2', spaceGuid: 's3', roles: ['developer'] }] })];
    expect(deadWeight({ ...base, users }).orgsNoUsers?.map(r => r.guid)).toEqual(['o3']);
  });

  it('lists spaces with service instances but no apps', () => {
    const serviceInstances = [serviceInstance('si1', 's2'), serviceInstance('si2', 's2'), serviceInstance('si3', 's1')];
    const rows = deadWeight({ ...base, serviceInstances }).spacesServicesNoApps;
    expect(rows?.map(r => [r.guid, r.why])).toEqual([['s2', '2 service instances, no apps']]);
  });

  it('says one service instance in the singular', () => {
    const rows = deadWeight({ ...base, serviceInstances: [serviceInstance('si1', 's2')] }).spacesServicesNoApps;
    expect(rows?.[0].why).toBe('1 service instance, no apps');
  });

  it('returns null for every list whose drain has not run, never an empty list', () => {
    const none = deadWeight({ cfGuid: 'cf-1', orgs });
    expect(none).toEqual({
      orgsNoSpaces: null,
      orgsNoApps: null,
      orgsNoUsers: null,
      appsNoRoutes: null,
      spacesServicesNoApps: null,
      buildpacksUnused: null,
      quotasUntouched: null,
    });
  });

  it('returns empty lists for a foundation with nothing dead', () => {
    const tidy = deadWeight({ cfGuid: 'cf-1', orgs: [orgs[0]], spaces: [spaces[0]], apps: [apps[0]] });
    expect(tidy.orgsNoSpaces).toEqual([]);
    expect(tidy.orgsNoApps).toEqual([]);
    expect(tidy.appsNoRoutes).toEqual([]);
  });
});

describe('deadWeight unused buildpacks', () => {
  const lifecycle = [
    { guid: 'a1', type: 'buildpack', pinned: false, buildpacks: [{ name: 'ruby_buildpack' }] },
    { guid: 'a2', type: 'buildpack', pinned: false, buildpacks: [{ name: 'https://git.example.com/bp.git' }] },
  ];

  it('is defined minus used, deduped across stacks, linked to the buildpacks tab', () => {
    const rows = deadWeight({
      ...base,
      buildpacksDefined: ['ruby_buildpack', 'go_buildpack', 'go_buildpack', 'java_buildpack', 'ruby_buildpack'],
      lifecycle,
    }).buildpacksUnused;
    expect(rows?.map(r => r.name)).toEqual(['go_buildpack', 'java_buildpack']);
    expect(rows?.[0]).toMatchObject({ why: 'no app staged with it', link: ['/cloud-foundry', 'cf-1', 'buildpacks'] });
  });

  it('needs both the defined list and the lifecycle measurement', () => {
    expect(deadWeight({ ...base, buildpacksDefined: ['ruby_buildpack'] }).buildpacksUnused).toBeNull();
    expect(deadWeight({ ...base, lifecycle }).buildpacksUnused).toBeNull();
  });
});

describe('deadWeight quotas assigned but untouched', () => {
  const quota = (guid: string, name: string): StOrgQuota => ({ guid, name, totalMemoryInMB: 1024 }) as StOrgQuota;
  const orgQuotas = [quota('q-default', 'default'), quota('q-big', 'big')];
  const quotaOrgs = [
    { ...org('o1'), quotaGuid: 'q-big' },
    { ...org('o2'), quotaGuid: 'q-big' },
    { ...org('o3'), quotaGuid: 'q-default' },
    { ...org('o4'), quotaGuid: 'q-big' },
  ];
  const quotaSpaces = [space('s1', 'o1'), space('s4', 'o4')];
  const running = [app('a1', { spaceGuid: 's1', orgGuid: 'o1', memory: 256, instances: 2 })];
  const input = { cfGuid: 'cf-1', orgs: quotaOrgs, spaces: quotaSpaces, apps: running, orgQuotas };

  it('lists orgs on a non-default quota that use no memory', () => {
    const rows = deadWeight(input).quotasUntouched;
    expect(rows?.map(r => r.guid)).toEqual(['o2', 'o4']);
    expect(rows?.[0]).toMatchObject({ why: 'quota big assigned, no memory in use', link: ['/cloud-foundry', 'cf-1', 'organizations', 'o2'] });
  });

  it('counts only started apps as use', () => {
    const stopped = [app('a1', { spaceGuid: 's1', orgGuid: 'o1', memory: 256, state: 'STOPPED' })];
    expect(deadWeight({ ...input, apps: stopped }).quotasUntouched?.map(r => r.guid)).toEqual(['o1', 'o2', 'o4']);
  });

  it('leaves out an org with service instances once they are loaded', () => {
    const rows = deadWeight({ ...input, serviceInstances: [serviceInstance('si1', 's4')] }).quotasUntouched;
    expect(rows?.map(r => r.guid)).toEqual(['o2']);
  });

  it('needs the quota definitions and the apps drain', () => {
    expect(deadWeight({ ...input, orgQuotas: undefined }).quotasUntouched).toBeNull();
    expect(deadWeight({ ...input, apps: undefined }).quotasUntouched).toBeNull();
  });
});
