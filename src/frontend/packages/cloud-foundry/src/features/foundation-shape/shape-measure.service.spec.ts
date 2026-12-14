import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';

import { CfInfoDataRegistry } from '../../services/endpoint-data/cf-info-data.registry';
import { ENVIRONMENT_LATENCY_SAMPLES, ShapeMeasureService, TOTALS_PROBES } from './shape-measure.service';

const probeUrl = (probe: { path: string; query?: string }, guid = 'cf-1') =>
  `/pp/v1/cf/${probe.path}/${guid}?return=counts${probe.query ? `&${probe.query}` : ''}`;

describe('ShapeMeasureService', () => {
  let service: ShapeMeasureService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideZonelessChangeDetection(),
        {
          provide: CfInfoDataRegistry,
          useValue: {
            acquire: () => ({
              load: () => of(undefined),
              info: () => ({ api_version: '3.199.0' }),
            }),
          },
        },
      ],
    });
    service = TestBed.inject(ShapeMeasureService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  it('states the totals cost as one request per probe', () => {
    expect(service.totalsCost()).toBe(`${TOTALS_PROBES.length} requests`);
  });

  describe('measureTotals', () => {
    it('probes every ecosystem resource with return=counts and records the counts', () => {
      service.measureTotals('cf-1');
      expect(service.inFlight().has('cf-1:totals')).toBe(true);

      for (const probe of TOTALS_PROBES) {
        const req = httpMock.expectOne(probeUrl(probe));
        req.flush({ totalResults: 7 });
      }
      httpMock.verify();

      const measured = service.totals().get('cf-1');
      expect(measured?.counts['buildpacks']).toBe(7);
      expect(measured?.counts['users']).toBe(7);
      expect(Object.keys(measured?.counts ?? {})).toHaveLength(TOTALS_PROBES.length);
      expect(measured?.fetchedAt).toBeInstanceOf(Date);
      expect(service.inFlight().has('cf-1:totals')).toBe(false);
    });

    it('records a failed probe as null without losing the others', () => {
      service.measureTotals('cf-1');
      for (const probe of TOTALS_PROBES) {
        const req = httpMock.expectOne(probeUrl(probe));
        if (probe.key === 'security_groups') {
          req.flush('nope', { status: 502, statusText: 'Bad Gateway' });
        } else {
          req.flush({ totalResults: 3 });
        }
      }
      const measured = service.totals().get('cf-1');
      expect(measured?.counts['security_groups']).toBeNull();
      expect(measured?.counts['stacks']).toBe(3);
    });

    it('ignores a re-measure while one is in flight', () => {
      service.measureTotals('cf-1');
      service.measureTotals('cf-1');
      for (const probe of TOTALS_PROBES) {
        const req = httpMock.expectOne(probeUrl(probe));
        req.flush({ totalResults: 1 });
      }
      httpMock.verify(); // a second round of probes would fail expectOne above
    });
  });

  describe('measureEcosystem', () => {
    it('drains stack and buildpack definitions into name lists', () => {
      service.measureEcosystem('cf-1');
      httpMock.expectOne('/pp/v1/cf/stacks/cf-1').flush({
        resources: [{ name: 'cflinuxfs4' }, { name: 'cflinuxfs3' }],
        totalResults: 2,
      });
      httpMock.expectOne('/pp/v1/cf/buildpacks/cf-1').flush({
        resources: [{ name: 'ruby_buildpack' }, { name: 'go_buildpack' }, { name: 'ruby_buildpack' }],
        totalResults: 3,
      });

      const measured = service.ecosystem().get('cf-1');
      expect(measured?.stacksDefined).toEqual(['cflinuxfs4', 'cflinuxfs3']);
      // Duplicate names are real (same buildpack on multiple stacks) — keep them.
      expect(measured?.buildpacksDefined).toEqual(['ruby_buildpack', 'go_buildpack', 'ruby_buildpack']);
      expect(service.inFlight().has('cf-1:ecosystem')).toBe(false);
    });

    it('drops the result entirely when a drain fails', () => {
      service.measureEcosystem('cf-1');
      httpMock.expectOne('/pp/v1/cf/stacks/cf-1').flush('nope', { status: 502, statusText: 'Bad Gateway' });
      httpMock.expectOne('/pp/v1/cf/buildpacks/cf-1').flush({ resources: [], totalResults: 0 });
      expect(service.ecosystem().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:ecosystem')).toBe(false);
    });
  });

  describe('measureEcosystem default stack', () => {
    it('keeps the name of the stack the foundation marks as default', () => {
      service.measureEcosystem('cf-1');
      httpMock.expectOne('/pp/v1/cf/stacks/cf-1').flush({
        resources: [{ name: 'cflinuxfs3', default: false }, { name: 'cflinuxfs4', default: true }],
        totalResults: 2,
      });
      httpMock.expectOne('/pp/v1/cf/buildpacks/cf-1').flush({ resources: [], totalResults: 0 });
      expect(service.ecosystem().get('cf-1')?.defaultStack).toBe('cflinuxfs4');
    });
  });

  describe('measureLifecycle', () => {
    const url = '/pp/v1/cf/app_lifecycle/cf-1';

    it('states its cost: the server pages the apps and their current droplets', () => {
      expect(service.lifecycleCost()).toBe('2 requests per 500 apps (apps and their current droplets), made by the console server');
    });

    it('records the per-app lifecycle rows', () => {
      service.measureLifecycle('cf-1');
      expect(service.inFlight().has('cf-1:lifecycle')).toBe(true);
      service.measureLifecycle('cf-1');
      httpMock.expectOne(url).flush({
        resources: [{ guid: 'a1', type: 'buildpack', buildpacks: [{ name: 'ruby_buildpack' }], stack: 'cflinuxfs4', pinned: true }],
        totalResults: 1,
      });
      httpMock.verify();
      const measured = service.lifecycle().get('cf-1');
      expect(measured?.apps.map(a => [a.guid, a.type, a.pinned])).toEqual([['a1', 'buildpack', true]]);
      expect(measured?.fetchedAt).toBeInstanceOf(Date);
      expect(service.inFlight().has('cf-1:lifecycle')).toBe(false);
    });

    it('records nothing when the request fails', () => {
      service.measureLifecycle('cf-1');
      httpMock.expectOne(url).flush('nope', { status: 502, statusText: 'Bad Gateway' });
      expect(service.lifecycle().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:lifecycle')).toBe(false);
    });
  });

  describe('measureQuotas', () => {
    const orgUrl = (page: number) => `/pp/v1/cf/organization_quotas/cf-1?per_page=500&page=${page}`;
    const spaceUrl = (page: number) => `/pp/v1/cf/space_quotas/cf-1?per_page=500&page=${page}`;

    it('states its cost: the two definition lists, usage comes from the apps already loaded', () => {
      expect(service.quotasCost()).toBe('2 requests, plus 1 per 500 quotas; usage is computed from the apps already loaded');
    });

    it('records both definition lists, draining every page', () => {
      service.measureQuotas('cf-1');
      expect(service.inFlight().has('cf-1:quotas')).toBe(true);
      service.measureQuotas('cf-1');
      httpMock.expectOne(orgUrl(1)).flush({ resources: [{ guid: 'q1', name: 'default' }], pagination: { totalPages: 2 } });
      httpMock.expectOne(orgUrl(2)).flush({ resources: [{ guid: 'q2', name: 'big' }], pagination: { totalPages: 2 } });
      httpMock.expectOne(spaceUrl(1)).flush({ resources: [{ guid: 'sq1', name: 'small' }], pagination: { totalPages: 1 } });
      httpMock.verify();

      const measured = service.quotas().get('cf-1');
      expect(measured?.orgQuotas.map(q => q.guid)).toEqual(['q1', 'q2']);
      expect(measured?.spaceQuotas.map(q => q.guid)).toEqual(['sq1']);
      expect(measured?.fetchedAt).toBeInstanceOf(Date);
      expect(service.inFlight().has('cf-1:quotas')).toBe(false);
    });

    it('records nothing when either list fails, so a gap never reads as no quotas', () => {
      service.measureQuotas('cf-1');
      httpMock.expectOne(orgUrl(1)).flush({ resources: [], pagination: { totalPages: 1 } });
      httpMock.expectOne(spaceUrl(1)).flush('nope', { status: 500, statusText: 'Server Error' });
      expect(service.quotas().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:quotas')).toBe(false);
    });
  });

  describe('measureUserKinds', () => {
    const pageUrl = (page: number) => `/pp/v1/cf/users/cf-1?per_page=500&page=${page}`;

    it('states its cost and that it reads the CF API only', () => {
      expect(service.userKindsCost()).toBe('1 request per 500 users, from the CF API (UAA is not read)');
    });

    it('classifies the drained users and keeps only the counts', () => {
      service.measureUserKinds('cf-1');
      expect(service.inFlight().has('cf-1:userKinds')).toBe(true);
      httpMock.expectOne(pageUrl(1)).flush({
        resources: [
          { guid: 'u1', username: 'alice', origin: 'uaa', cnsiGuid: 'cf-1', orgRoles: [], spaceRoles: [] },
          { guid: 'ci', username: '', origin: '', presentationName: 'ci', cnsiGuid: 'cf-1', orgRoles: [], spaceRoles: [] },
        ],
        pagination: { totalResults: 2, totalPages: 1 },
      });
      httpMock.verify();

      const measured = service.userKinds().get('cf-1');
      expect(measured?.kinds).toEqual({ individual: 1, client_credentials: 1, system: 0, unknown: 0 });
      expect(measured?.total).toBe(2);
      expect(service.inFlight().has('cf-1:userKinds')).toBe(false);
    });

    it('records nothing when the drain fails', () => {
      service.measureUserKinds('cf-1');
      httpMock.expectOne(pageUrl(1)).flush('nope', { status: 500, statusText: 'Server Error' });
      expect(service.userKinds().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:userKinds')).toBe(false);
    });
  });

  describe('measureRoles', () => {
    const pageUrl = (page: number) => `/pp/v1/cf/users/cf-1?per_page=500&page=${page}`;

    it('takes the whole users-and-roles join in one drained request', () => {
      expect(service.rolesCost()).toBe('1 request per 500 users');
      service.measureRoles('cf-1');
      expect(service.inFlight().has('cf-1:roles')).toBe(true);

      httpMock.expectOne(pageUrl(1)).flush({
        resources: [{ guid: 'u1', username: 'alice', cnsiGuid: 'cf-1', orgRoles: [{ orgGuid: 'o1', roles: ['org_manager'] }], spaceRoles: [] }],
        pagination: { totalResults: 1, totalPages: 1 },
      });
      httpMock.verify();

      const measured = service.roles().get('cf-1');
      expect(measured?.users.map(u => u.username)).toEqual(['alice']);
      expect(measured?.fetchedAt).toBeInstanceOf(Date);
      expect(service.inFlight().has('cf-1:roles')).toBe(false);
    });

    it('drains every page — a >500-user foundation keeps its later-page users', () => {
      service.measureRoles('cf-1');
      httpMock.expectOne(pageUrl(1)).flush({
        resources: [{ guid: 'u1', username: 'alice', cnsiGuid: 'cf-1', orgRoles: [], spaceRoles: [] }],
        pagination: { totalResults: 501, totalPages: 2 },
      });
      httpMock.expectOne(pageUrl(2)).flush({
        resources: [{ guid: 'u2', username: 'fw-lab-norm-07', cnsiGuid: 'cf-1', orgRoles: [], spaceRoles: [{ orgGuid: 'o1', spaceGuid: 's1', roles: ['developer'] }] }],
        pagination: { totalResults: 501, totalPages: 2 },
      });
      httpMock.verify();

      expect(service.roles().get('cf-1')?.users.map(u => u.username)).toEqual(['alice', 'fw-lab-norm-07']);
    });

    it('records nothing when the fetch fails, so failure never reads as "no grants"', () => {
      service.measureRoles('cf-1');
      httpMock.expectOne(pageUrl(1)).flush('nope', { status: 403, statusText: 'Forbidden' });
      expect(service.roles().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:roles')).toBe(false);
    });

    it('distinguishes a foundation with no users from a failure', () => {
      service.measureRoles('cf-1');
      httpMock.expectOne(pageUrl(1)).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
      expect(service.roles().get('cf-1')?.users).toEqual([]);
    });
  });

  describe('count gaps', () => {
    it('probes bindings, isolation segments and the managed/user-provided instance split', () => {
      const urls = TOTALS_PROBES.map(p => probeUrl(p));
      expect(urls).toContain('/pp/v1/cf/service_credential_bindings/cf-1?return=counts');
      expect(urls).toContain('/pp/v1/cf/isolation_segments/cf-1?return=counts');
      expect(urls).toContain('/pp/v1/cf/service_instances/cf-1?return=counts&type=managed');
      expect(urls).toContain('/pp/v1/cf/service_instances/cf-1?return=counts&type=user-provided');
      const keys = TOTALS_PROBES.map(p => p.key);
      expect(keys).toEqual(expect.arrayContaining([
        'service_credential_bindings', 'isolation_segments',
        'service_instances_managed', 'service_instances_user_provided',
      ]));
    });
  });

  describe('measureBindings', () => {
    const pageUrl = (page: number) => `/pp/v1/cf/service_credential_bindings/cf-1?type=app&per_page=500&page=${page}`;
    const binding = (app: string, si: string) => ({ guid: `${app}-${si}`, type: 'app', app: { guid: app }, serviceInstance: { guid: si } });

    it('states its cost as one request per 500 bindings', () => {
      expect(service.bindingsCost()).toBe('1 request per 500 app bindings');
    });

    it('drains every page and tallies bindings per app and per instance', () => {
      service.measureBindings('cf-1');
      expect(service.inFlight().has('cf-1:bindings')).toBe(true);
      httpMock.expectOne(pageUrl(1)).flush({
        resources: [binding('a1', 's1'), binding('a1', 's2')],
        pagination: { totalResults: 3, totalPages: 2 },
      });
      httpMock.expectOne(pageUrl(2)).flush({
        resources: [binding('a2', 's1')],
        pagination: { totalResults: 3, totalPages: 2 },
      });
      httpMock.verify();

      const measured = service.bindings().get('cf-1');
      expect(measured?.total).toBe(3);
      expect(measured?.perApp.slice().sort()).toEqual([1, 2]);
      expect(measured?.perInstance.slice().sort()).toEqual([1, 2]);
      expect(service.inFlight().has('cf-1:bindings')).toBe(false);
    });

    it('records nothing when a page fails', () => {
      service.measureBindings('cf-1');
      httpMock.expectOne(pageUrl(1)).flush('nope', { status: 502, statusText: 'Bad Gateway' });
      expect(service.bindings().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:bindings')).toBe(false);
    });
  });

  describe('measureRoutes', () => {
    const routesUrl = '/pp/v1/cf/routes/cf-1';
    const domainsUrl = (page: number) => `/pp/v1/cf/domains/cf-1?per_page=500&page=${page}`;
    const domainRow = (guid: string, owningOrgGuid?: string) => ({ guid, name: `${guid}.example.com`, owningOrgGuid });
    const routeRow = (guid: string, domainGuid: string, appGuids: string[] = []) =>
      ({ guid, url: `${guid}.example.com`, domainGuid, appGuids });

    it('states its cost: one routes request plus one per 500 domains', () => {
      expect(service.routesCost()).toBe('1 request for routes, plus 1 per 500 domains');
    });

    it('takes the routes list and drains every page of domains', () => {
      service.measureRoutes('cf-1');
      expect(service.inFlight().has('cf-1:routes')).toBe(true);
      httpMock.expectOne(routesUrl).flush({
        resources: [routeRow('r1', 'd1', ['a1', 'a2']), routeRow('r2', 'd2')],
        totalResults: 2,
      });
      httpMock.expectOne(domainsUrl(1)).flush({
        resources: [domainRow('d1')],
        pagination: { totalResults: 2, totalPages: 2 },
      });
      httpMock.expectOne(domainsUrl(2)).flush({
        resources: [domainRow('d2', 'o1')],
        pagination: { totalResults: 2, totalPages: 2 },
      });
      httpMock.verify();

      const measured = service.routes().get('cf-1');
      expect(measured?.routeCount).toBe(2);
      expect(measured?.domains.map(d => [d.guid, d.scope, d.routes])).toEqual([
        ['d1', 'shared', 1],
        ['d2', 'private', 1],
      ]);
      expect(measured?.multiDestination.map(r => r.guid)).toEqual(['r1']);
      expect(service.inFlight().has('cf-1:routes')).toBe(false);
    });

    it('records nothing when either request fails', () => {
      service.measureRoutes('cf-1');
      httpMock.expectOne(routesUrl).flush('nope', { status: 502, statusText: 'Bad Gateway' });
      httpMock.expectOne(domainsUrl(1)).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
      expect(service.routes().get('cf-1')).toBeUndefined();
      expect(service.inFlight().has('cf-1:routes')).toBe(false);
    });
  });

  describe('measureEnvironment', () => {
    const latencyUrl = '/pp/v1/cf/buildpacks/cf-1?return=counts';

    it('states the cost including the sample count', () => {
      expect(service.environmentCost()).toBe('up to 6 requests (5 timed)');
      expect(ENVIRONMENT_LATENCY_SAMPLES).toBe(5);
    });

    it('records the API version and the median of five sequential round trips', () => {
      service.measureEnvironment('cf-1');
      expect(service.inFlight().has('cf-1:environment')).toBe(true);
      for (let i = 0; i < 5; i++) {
        httpMock.expectOne(latencyUrl).flush({ totalResults: 1 });
      }
      httpMock.verify();

      const measured = service.environment().get('cf-1');
      expect(measured?.cfApiVersion).toBe('3.199.0');
      expect(measured?.latency?.samples).toBe(5);
      expect(measured?.latency?.medianMs).toBeGreaterThanOrEqual(0);
      expect(service.inFlight().has('cf-1:environment')).toBe(false);
    });

    it('keeps the version but drops latency when a sample fails', () => {
      service.measureEnvironment('cf-1');
      httpMock.expectOne(latencyUrl).flush('nope', { status: 502, statusText: 'Bad Gateway' });
      const measured = service.environment().get('cf-1');
      expect(measured?.cfApiVersion).toBe('3.199.0');
      expect(measured?.latency).toBeUndefined();
    });
  });
});
