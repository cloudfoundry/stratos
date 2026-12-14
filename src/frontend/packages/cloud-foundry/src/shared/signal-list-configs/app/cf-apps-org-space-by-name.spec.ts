import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HttpClient } from '@angular/common/http';
import { of } from 'rxjs';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DashboardDataService } from '@stratosui/core';
import { CfAppsSignalConfigService } from './cf-apps-signal-config.service';
import { CloudFoundryService } from '../../data-services/cloud-foundry.service';
import type { StApp } from '../../../services/endpoint-data/stratos-types';

// Two mirrored foundations: the same org and space names, different guids.
const ORGS: Record<string, { guid: string; name: string }[]> = {
  'cf-qa': [{ guid: 'qa-platform', name: 'platform' }, { guid: 'qa-sandbox', name: 'sandbox' }],
  'cf-prod': [{ guid: 'prod-platform', name: 'platform' }],
};
const SPACES: Record<string, { guid: string; name: string; orgGuid: string }[]> = {
  'cf-qa': [{ guid: 'qa-dev', name: 'dev', orgGuid: 'qa-platform' }, { guid: 'qa-sb-dev', name: 'dev', orgGuid: 'qa-sandbox' }],
  'cf-prod': [{ guid: 'prod-dev', name: 'dev', orgGuid: 'prod-platform' }, { guid: 'prod-live', name: 'live', orgGuid: 'prod-platform' }],
};

function makeHttp(): HttpClient {
  return {
    get: vi.fn((url: string) => {
      for (const cnsi of Object.keys(ORGS)) {
        if (url.startsWith(`/pp/v1/cf/orgs/${cnsi}`)) {
          return of({ resources: ORGS[cnsi].map(o => ({ ...o, cnsiGuid: cnsi, createdAt: '', updatedAt: '' })) });
        }
        if (url.startsWith(`/pp/v1/cf/spaces/${cnsi}`)) {
          return of({ resources: SPACES[cnsi].map(s => ({ ...s, cnsiGuid: cnsi, createdAt: '', updatedAt: '' })) });
        }
      }
      return of({ resources: [], pagination: { totalResults: 0, totalPages: 1, next: null, previous: null, first: { href: '' }, last: { href: '' } } });
    }),
  } as unknown as HttpClient;
}

function app(guid: string, cnsiGuid: string, orgGuid: string, orgName: string, spaceGuid: string, spaceName: string): StApp {
  return { guid, name: guid, state: 'STARTED', cnsiGuid, orgGuid, orgName, spaceGuid, spaceName, instances: 1, routes: [], createdAt: '', updatedAt: '' };
}
const qaApp = app('qa-app', 'cf-qa', 'qa-platform', 'platform', 'qa-dev', 'dev');
const prodApp = app('prod-app', 'cf-prod', 'prod-platform', 'platform', 'prod-dev', 'dev');
const sandboxApp = app('sb-app', 'cf-qa', 'qa-sandbox', 'sandbox', 'qa-sb-dev', 'dev');
const liveApp = app('live-app', 'cf-prod', 'prod-platform', 'platform', 'prod-live', 'live');

async function setup(scope = ['cf-qa', 'cf-prod']) {
  TestBed.configureTestingModule({
    providers: [
      { provide: HttpClient, useValue: makeHttp() },
      { provide: CloudFoundryService, useValue: { connectedCFEndpoints: signal(scope.map(guid => ({ guid, name: guid }))) } },
      CfAppsSignalConfigService,
    ],
  });
  const svc = TestBed.inject(CfAppsSignalConfigService);
  const dashboard = TestBed.inject(DashboardDataService);
  svc.initialize(scope);
  await svc.ensureNamesLoaded(scope);
  TestBed.tick();
  return { svc, dashboard };
}

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => TestBed.resetTestingModule());

describe('CfAppsSignalConfigService: match org and space by name', () => {
  it('is off by default: orgs stay one entry per guid', async () => {
    const { svc } = await setup();
    expect(svc.orgSpaceByName()).toBe(false);
    expect(svc.orgOptions().filter(o => o.label === 'platform')).toHaveLength(2);
  });

  it('lists each org and space name once and filters every CF that has it', async () => {
    const { svc } = await setup();
    svc.setOrgSpaceByName(true);
    TestBed.tick();
    expect(svc.orgOptions()).toEqual([
      { label: 'All', value: null },
      { label: 'platform', value: 'platform' },
      { label: 'sandbox', value: 'sandbox' },
    ]);
    svc.selectedOrg.set('platform');
    TestBed.tick();
    // Spaces of every org named platform, each name once.
    expect(svc.spaceOptions().map(o => o.value)).toEqual([null, 'dev', 'live']);
    svc.selectedSpace.set('dev');
    TestBed.tick();
    const pred = svc.filter();
    expect(pred(qaApp)).toBe(true);
    expect(pred(prodApp)).toBe(true);
    expect(pred(sandboxApp)).toBe(false);
    expect(pred(liveApp)).toBe(false);
  });

  it('is not offered for a single CF, and picking a CF goes back to guids', async () => {
    const single = await setup(['cf-qa']);
    single.dashboard.setMatchOrgSpaceByName(true);
    expect(single.svc.orgSpaceByNameAvailable()).toBe(false);
    expect(single.svc.orgSpaceByName()).toBe(false);
    TestBed.resetTestingModule();

    const { svc } = await setup();
    svc.setOrgSpaceByName(true);
    TestBed.tick();
    svc.selectedOrg.set('platform');
    TestBed.tick();
    svc.selectedCnsi.set('cf-qa');
    TestBed.tick();
    expect(svc.orgSpaceByName()).toBe(false);
    // The name selection does not carry over as a guid filter.
    expect(svc.selectedOrg()).toBeNull();
    expect(svc.orgOptions().map(o => o.value)).toEqual([null, 'qa-platform', 'qa-sandbox']);
  });

  it('clears the org and space selection when switched', async () => {
    const { svc } = await setup();
    svc.selectedOrg.set('qa-platform');
    svc.selectedSpace.set('qa-dev');
    TestBed.tick();
    svc.setOrgSpaceByName(true);
    TestBed.tick();
    expect(svc.selectedOrg()).toBeNull();
    expect(svc.selectedSpace()).toBeNull();
  });
});
