import { describe, expect, it } from 'vitest';

import { DEFAULT_SHOW_TOP, rankBoards, takeTop } from './shape-rank';
import { app, org, space } from './testing/entity-builders';

const orgs = [
  { ...org('o1'), name: 'alpha' },
  { ...org('o2'), name: 'beta' },
  { ...org('o3'), name: 'gamma' },
];
const spaces = [
  { ...space('s1', 'o1'), name: 'dev' },
  { ...space('s2', 'o1'), name: 'prod' },
  { ...space('s3', 'o2'), name: 'dev' },
];
const apps = [
  app('a1', { name: 'web', spaceGuid: 's1', orgGuid: 'o1', memory: 256, instances: 4 }),
  app('a2', { name: 'api', spaceGuid: 's1', orgGuid: 'o1', memory: 512, instances: 1 }),
  app('a3', { name: 'job', spaceGuid: 's3', orgGuid: 'o2', memory: 1024, instances: 2 }),
  app('a4', { name: 'nomem', spaceGuid: 's2', orgGuid: 'o1', instances: 3 }),
];

describe('rankBoards', () => {
  const boards = rankBoards('cf-1', orgs, spaces, apps);

  it('ranks orgs by apps, largest first, omitting zero rows', () => {
    expect(boards.orgsByApps.map(r => [r.name, r.value])).toEqual([['alpha', 3], ['beta', 1]]);
  });

  it('ranks orgs by spaces', () => {
    expect(boards.orgsBySpaces.map(r => [r.name, r.value])).toEqual([['alpha', 2], ['beta', 1]]);
  });

  it('sums memory x instances per org, counting an app with no memory as nothing', () => {
    expect(boards.orgsByMemory.map(r => [r.name, r.value])).toEqual([['beta', 2048], ['alpha', 1536]]);
  });

  it('ranks spaces by apps and apps by memory x instances', () => {
    expect(boards.spacesByApps.map(r => [r.name, r.value])).toEqual([['dev', 2], ['dev', 1], ['prod', 1]]);
    expect(boards.appsByMemory.map(r => [r.name, r.value])).toEqual([['job', 2048], ['web', 1024], ['api', 512]]);
  });

  it('scales each bar against the top value', () => {
    expect(boards.orgsByApps.map(r => r.pct)).toEqual([100, (1 / 3) * 100]);
  });

  it('breaks ties by name', () => {
    expect(boards.spacesByApps.map(r => r.guid)).toEqual(['s1', 's3', 's2']);
  });

  it('links to the console pages for the org, space and app', () => {
    expect(boards.orgsByApps[0].link).toEqual(['/cloud-foundry', 'cf-1', 'organizations', 'o1']);
    expect(boards.spacesByApps[0].link).toEqual(['/cloud-foundry', 'cf-1', 'organizations', 'o1', 'spaces', 's1', 'summary']);
    expect(boards.appsByMemory[0].link).toEqual(['/applications', 'cf-1', 'a3']);
  });

  it('is empty for an empty foundation', () => {
    expect(rankBoards('cf-1', [], [], []).orgsByApps).toEqual([]);
  });
});

describe('takeTop', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ guid: `g${i}` }));

  it('defaults to ten', () => {
    expect(DEFAULT_SHOW_TOP).toBe(10);
    expect(takeTop(rows, DEFAULT_SHOW_TOP)).toHaveLength(10);
  });

  it('shows everything for null (All)', () => {
    expect(takeTop(rows, null)).toHaveLength(30);
  });
});
