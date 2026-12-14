import { describe, expect, it } from 'vitest';

import { StAppLifecycle } from '../../services/endpoint-data/stratos-types';
import { buildLifecycleComposition, buildpackBoard, stackStragglers } from './shape-lifecycle';
import { app } from './testing/entity-builders';

const row = (guid: string, type: string, buildpacks: string[], pinned = false, stack = 'cflinuxfs4'): StAppLifecycle => ({
  guid,
  type,
  stack,
  pinned,
  buildpacks: buildpacks.map(name => ({ name })),
});

const apps = [
  row('a1', 'buildpack', ['ruby_buildpack'], true),
  row('a2', 'buildpack', ['ruby_buildpack', 'nodejs_buildpack']),
  row('a3', 'buildpack', ['https://git.example.com/secret/bp.git']),
  row('a4', 'docker', []),
  row('a5', 'cnb', ['paketo']),
];

describe('buildLifecycleComposition', () => {
  const composition = buildLifecycleComposition(apps, ['ruby_buildpack', 'nodejs_buildpack', 'ruby_buildpack']);

  it('splits apps by lifecycle type, keeping all three kinds visible', () => {
    expect(composition.lifecycle_by_type).toEqual({ buildpack: 3, docker: 1, cnb: 1 });
    expect(buildLifecycleComposition([row('a', 'buildpack', [])]).lifecycle_by_type).toEqual({ buildpack: 1, docker: 0, cnb: 0 });
  });

  it('counts pinned and detected over the apps that stage from a buildpack, never docker', () => {
    expect(composition.buildpack_selection).toEqual({ pinned: 1, detected: 3 });
  });

  it('counts apps per defined buildpack, once per app', () => {
    expect(composition.buildpacks_used_by_apps['ruby_buildpack']).toBe(2);
    expect(composition.buildpacks_used_by_apps['nodejs_buildpack']).toBe(1);
  });

  it('folds buildpacks that are not defined on the foundation into (other), so no custom URL leaves', () => {
    expect(composition.buildpacks_used_by_apps['(other)']).toBe(2);
    expect(JSON.stringify(composition)).not.toContain('git.example.com');
  });

  it('without the defined list treats a URL-like name as custom', () => {
    const blind = buildLifecycleComposition(apps);
    expect(blind.buildpacks_used_by_apps['ruby_buildpack']).toBe(2);
    expect(JSON.stringify(blind)).not.toContain('git.example.com');
  });
});

describe('buildpackBoard', () => {
  it('ranks the buildpacks by apps, custom ones by their own name, linked to the buildpacks tab', () => {
    const board = buildpackBoard('cf-1', apps);
    expect(board[0]).toMatchObject({ name: 'ruby_buildpack', value: 2, link: ['/cloud-foundry', 'cf-1', 'buildpacks'] });
    expect(board.map(r => r.name)).toContain('https://git.example.com/secret/bp.git');
  });
});

describe('stackStragglers', () => {
  const sessionApps = [
    app('a1', { stackName: 'cflinuxfs4' }),
    app('a2', { stackName: 'cflinuxfs3' }),
    app('a3', { stackName: 'cflinuxfs3', name: 'aaa' }),
    app('a4', {}),
  ];

  it('names the apps whose stack is not the default, by stack then name', () => {
    const rows = stackStragglers('cf-1', sessionApps, 'cflinuxfs4');
    expect(rows.map(r => [r.name, r.why])).toEqual([['aaa', 'on cflinuxfs3'], ['app-a2', 'on cflinuxfs3']]);
    expect(rows[0].link).toEqual(['/applications', 'cf-1', 'a3']);
  });

  it('skips apps that report no stack, such as docker apps', () => {
    expect(stackStragglers('cf-1', sessionApps, 'cflinuxfs4').map(r => r.guid)).not.toContain('a4');
  });
});
