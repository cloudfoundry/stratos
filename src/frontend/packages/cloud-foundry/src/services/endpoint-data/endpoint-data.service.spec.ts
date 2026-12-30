import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { HttpClient, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { StratosDiagnostics } from '../diagnostics/stratos-diagnostics.service';
import { EndpointDataService } from './endpoint-data.service';
import { EndpointDataShim } from './endpoint-data.shim';

const ORGS_URL = '/pp/v1/cf/orgs/test-cnsi-guid?return=counts';
const APPS_URL = '/pp/v1/cf/apps/test-cnsi-guid?return=recent';
const ROUTES_URL = '/pp/v1/cf/routes/test-cnsi-guid?return=counts';
const ORGS_FULL_URL = '/pp/v1/cf/orgs/test-cnsi-guid?per_page=500&page=1&enrich=none';
// Refreshes and loadOrgCounts() ask for the spaces and apps of each org too.
const ORGS_WITH_COUNTS_URL = '/pp/v1/cf/orgs/test-cnsi-guid?per_page=500&page=1';
const APPS_FULL_URL = '/pp/v1/cf/apps/test-cnsi-guid?per_page=500&page=1';
const SPACES_FULL_URL = '/pp/v1/cf/spaces/test-cnsi-guid?per_page=500&page=1&enrich=none';

const SERVICE_INSTANCES_COUNTS_URL = '/pp/v1/cf/service_instances/test-cnsi-guid?return=counts';
const SERVICE_OFFERINGS_COUNTS_URL = '/pp/v1/cf/service_offerings/test-cnsi-guid?return=counts';
const SERVICE_PLANS_COUNTS_URL = '/pp/v1/cf/service_plans/test-cnsi-guid?return=counts';
const SERVICE_BROKERS_COUNTS_URL = '/pp/v1/cf/service_brokers/test-cnsi-guid?return=counts';

const SERVICE_INSTANCES_FULL_URL = '/pp/v1/cf/service_instances/test-cnsi-guid?return=summary&per_page=500&page=1';
const SERVICE_OFFERINGS_FULL_URL = '/pp/v1/cf/service_offerings/test-cnsi-guid?return=summary&per_page=500&page=1';
const SERVICE_PLANS_FULL_URL = '/pp/v1/cf/service_plans/test-cnsi-guid?return=summary&per_page=500&page=1';
const SERVICE_BROKERS_FULL_URL = '/pp/v1/cf/service_brokers/test-cnsi-guid?return=summary&per_page=500&page=1';

describe('EndpointDataService', () => {
  let httpMock: HttpTestingController;
  let shimSpy: { write: ReturnType<typeof vi.fn> };
  let service: EndpointDataService;
  let diagnostics: StratosDiagnostics;

  beforeEach(() => {
    shimSpy = { write: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: EndpointDataShim, useValue: shimSpy },
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    diagnostics = TestBed.inject(StratosDiagnostics);
    diagnostics.reset();
    service = new EndpointDataService(
      TestBed.inject(HttpClient),
      shimSpy as unknown as EndpointDataShim,
      'test-cnsi-guid',
      diagnostics,
    );
  });

  afterEach(() => httpMock.verify());

  it('starts with empty signals and isLoading false', () => {
    expect(service.orgs()).toEqual([]);
    expect(service.apps()).toEqual([]);
    expect(service.recentApps()).toEqual([]);
    expect(service.spaces()).toEqual([]);
    expect(service.orgCount()).toBe(0);
    expect(service.appCount()).toBe(0);
    expect(service.routeCount()).toBe(0);
    expect(service.isLoading()).toBeFalsy();
    expect(service.isLoadingDetails()).toBeFalsy();
    expect(service.errors()).toEqual([]);
    expect(service.lastFetched()).toBeNull();
    expect(service.detailsLastFetched()).toBeNull();
  });

  it('sets isLoading true while counts requests are in flight', () => {
    service.load().subscribe();
    expect(service.isLoading()).toBeTruthy();
    httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(APPS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
  });

  it('updates count signals and recent apps from load()', async () => {
    // Backend now echoes cnsiGuid on every StApp/StOrg/StSpace; mocks
    // shape responses the same way the real handlers do.
    const mockRecentApps = [
      { guid: 'app-1', name: 'App One', state: 'STARTED', cnsiGuid: 'test-cnsi-guid', orgGuid: '', spaceGuid: 'sp-1', instances: 1, createdAt: '', updatedAt: '' },
    ];
    service.load().subscribe();
    httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 56 });
    httpMock.expectOne(APPS_URL).flush({ resources: mockRecentApps, totalResults: 123 });
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 47 });
    await Promise.resolve();
    expect(service.orgCount()).toBe(56);
    expect(service.appCount()).toBe(123);
    expect(service.routeCount()).toBe(47);
    expect(service.recentApps()).toEqual(mockRecentApps);
    // load() does not populate the full arrays — that's loadDetails()'s job.
    expect(service.orgs()).toEqual([]);
    expect(service.apps()).toEqual([]);
    expect(service.spaces()).toEqual([]);
    expect(service.isLoading()).toBeFalsy();
    expect(service.lastFetched()).not.toBeNull();
  });

  it('adds error when one sub-request fails', async () => {
    service.load().subscribe({ error: () => {} });
    httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 56 });
    httpMock.expectOne(APPS_URL).error(new ErrorEvent('Network error'));
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
    await Promise.resolve();
    expect(service.orgCount()).toBe(56);
    expect(service.errors().length).toBe(1);
    expect(service.errors()[0].resource).toBe('apps');
    expect(service.errors()[0].recoverable).toBeTruthy();
    expect(service.isLoading()).toBeFalsy();
  });

  it('retains count signals across a second load that fails', async () => {
    service.load().subscribe();
    httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 56 });
    httpMock.expectOne(APPS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
    await Promise.resolve();

    service.load().subscribe({ error: () => {} });
    httpMock.expectOne(ORGS_URL).error(new ErrorEvent('Network error'));
    httpMock.expectOne(APPS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
    await Promise.resolve();

    expect(service.orgCount()).toBe(56);
  });

  it('does NOT call shim.write() from load() — only loadDetails() dispatches to the store', async () => {
    service.load().subscribe();
    httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(APPS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
    await Promise.resolve();
    expect(shimSpy.write).not.toHaveBeenCalled();
  });

  it('loadDetails() populates full orgs, apps, spaces and fires shim.write', async () => {
    // Backend echoes cnsiGuid on every StOrg/StApp/StSpace; mocks shape
    // the responses the same way the native handlers do so the service
    // reads the field directly without any client-side stamping.
    const mockOrgs = [{ guid: 'org-1', cnsiGuid: 'test-cnsi-guid', name: 'Org One', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' }];
    const mockApps = [
      { guid: 'app-1', cnsiGuid: 'test-cnsi-guid', name: 'App One', state: 'STARTED', orgGuid: '', spaceGuid: 'sp-1', instances: 1, createdAt: '', updatedAt: '' },
      { guid: 'app-2', cnsiGuid: 'test-cnsi-guid', name: 'App Two', state: 'STOPPED', orgGuid: '', spaceGuid: 'sp-2', instances: 0, createdAt: '', updatedAt: '' },
    ];
    const mockSpaces = [
      { guid: 'sp-1', cnsiGuid: 'test-cnsi-guid', name: 'Space One', orgGuid: 'org-1', createdAt: '', updatedAt: '' },
    ];
    service.loadDetails().subscribe();
    expect(service.isLoadingDetails()).toBeTruthy();
    httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, totalResults: 1 });
    httpMock.expectOne(APPS_FULL_URL).flush({ resources: mockApps, totalResults: 2 });
    httpMock.expectOne(SPACES_FULL_URL).flush({ resources: mockSpaces, totalResults: 1 });
    await Promise.resolve();
    expect(service.orgs()).toEqual(mockOrgs);
    expect(service.apps()).toEqual(mockApps);
    expect(service.spaces()).toEqual(mockSpaces);
    expect(service.orgCount()).toBe(1);
    expect(service.appCount()).toBe(2);
    expect(service.isLoadingDetails()).toBeFalsy();
    expect(service.detailsLastFetched()).not.toBeNull();
    expect(shimSpy.write).toHaveBeenCalledWith(
      'test-cnsi-guid',
      expect.objectContaining({
        orgs: mockOrgs, orgCount: 1,
        apps: mockApps, appCount: 2,
        spaces: mockSpaces,
      }),
    );
  });

  it('loadDetails() drains all pages when pagination.totalPages > 1', async () => {
    // Regression guard: the previous implementation capped at ?page=1
    // (silently truncating to 500 rows on large CFs). The drain fetches
    // page 1 inline, then pages 2..N in parallel via the totalPages
    // metadata from the StratosPagedResponse envelope.
    const orgsPage1 = [
      { guid: 'org-1', name: 'Org One', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' },
    ];
    const orgsPage2 = [
      { guid: 'org-2', name: 'Org Two', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' },
    ];
    const orgsPage3 = [
      { guid: 'org-3', name: 'Org Three', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' },
    ];

    service.loadDetails().subscribe();

    // Page 1 fires for all three resources; apps + spaces report single-
    // page totalPages so they don't drain further.
    httpMock.expectOne(ORGS_FULL_URL).flush({
      resources: orgsPage1,
      pagination: { totalResults: 3, totalPages: 3 },
    });
    httpMock.expectOne(APPS_FULL_URL).flush({
      resources: [], pagination: { totalResults: 0, totalPages: 1 },
    });
    httpMock.expectOne(SPACES_FULL_URL).flush({
      resources: [], pagination: { totalResults: 0, totalPages: 1 },
    });

    // After page 1 lands, the orgs drain triggers pages 2 + 3 in parallel.
    httpMock.expectOne('/pp/v1/cf/orgs/test-cnsi-guid?per_page=500&page=2&enrich=none').flush({
      resources: orgsPage2,
      pagination: { totalResults: 3, totalPages: 3 },
    });
    httpMock.expectOne('/pp/v1/cf/orgs/test-cnsi-guid?per_page=500&page=3&enrich=none').flush({
      resources: orgsPage3,
      pagination: { totalResults: 3, totalPages: 3 },
    });

    await Promise.resolve();

    expect(service.orgs().length).toBe(3);
    expect(service.orgs().map(o => o.guid)).toEqual(['org-1', 'org-2', 'org-3']);
    expect(service.orgCount()).toBe(3);
  });

  it('loadDetails() reads totalResults from the StratosPagedResponse pagination envelope', async () => {
    // Regression: the bounded ?per_page passthrough wraps responses in
    // StratosPagedResponse — totals live under pagination.totalResults rather
    // than at the top level. dev.38 briefly broke the home card by reading
    // resp.totalResults (undefined) and zeroing the count signal after the
    // counts fast-path had already populated it. The tap reads either shape.
    const mockOrgs = [{ guid: 'org-1', name: 'Org One', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' }];
    const mockApps = [{ guid: 'app-1', name: 'App One', state: 'STARTED', orgGuid: '', spaceGuid: '', instances: 1, createdAt: '', updatedAt: '' }];
    const mockSpaces = [{ guid: 'sp-1', name: 'Space One', orgGuid: 'org-1', createdAt: '', updatedAt: '' }];
    service.loadDetails().subscribe();
    httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 7 } });
    httpMock.expectOne(APPS_FULL_URL).flush({ resources: mockApps, pagination: { totalResults: 4 } });
    httpMock.expectOne(SPACES_FULL_URL).flush({ resources: mockSpaces, pagination: { totalResults: 12 } });
    await Promise.resolve();
    expect(service.orgCount()).toBe(7);
    expect(service.appCount()).toBe(4);
  });

  it('emits service-call-count + cache-miss on first load, cache-hit on warm second load', async () => {
    // First load — cold, should be cache-miss and fire HTTP.
    service.load().subscribe();
    httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 0 });
    httpMock.expectOne(APPS_URL).flush({ resources: [{ guid: 'a1', name: 'A', state: 'STARTED', orgGuid: '', spaceGuid: '', instances: 1, createdAt: '', updatedAt: '' }], totalResults: 1 });
    httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
    await Promise.resolve();

    // Second load — warm (lastFetched non-null, recentApps non-empty) — should
    // be cache-hit and short-circuit WITHOUT firing HTTP. httpMock.verify()
    // below would throw if any of the three URLs were re-requested.
    service.load().subscribe();
    await Promise.resolve();
    await diagnostics.waitForFlush();

    const snap = diagnostics.snapshot();
    const callCount = snap.counters['service-call-count']?.find(c => c.dimensions.method === 'load');
    expect(callCount?.count).toBe(2);
    const miss = snap.counters['cache-miss']?.find(c => c.dimensions.method === 'load');
    const hit = snap.counters['cache-hit']?.find(c => c.dimensions.method === 'load');
    expect(miss?.count).toBe(1);
    expect(hit?.count).toBe(1);
    httpMock.verify(); // no pending requests — confirms the cache-hit short-circuit
  });

  // -------------------------------------------------------------------------
  // Services-domain extension (services-domain signal+V3 slice, step 3)
  // -------------------------------------------------------------------------

  it('starts with empty service signals and 0 counts', () => {
    expect(service.serviceInstances()).toEqual([]);
    expect(service.serviceOfferings()).toEqual([]);
    expect(service.servicePlans()).toEqual([]);
    expect(service.serviceBrokers()).toEqual([]);
    expect(service.serviceCredentialBindings()).toEqual([]);
    expect(service.serviceInstancesCount()).toBe(0);
    expect(service.serviceOfferingsCount()).toBe(0);
    expect(service.servicePlansCount()).toBe(0);
    expect(service.serviceBrokersCount()).toBe(0);
    expect(service.isLoadingServicesCounts()).toBeFalsy();
    expect(service.servicesCountsLastFetched()).toBeNull();
  });

  it('loadServicesCounts() populates all four count signals in parallel', async () => {
    const promise = service.loadServicesCounts();
    expect(service.isLoadingServicesCounts()).toBeTruthy();
    httpMock.expectOne(SERVICE_INSTANCES_COUNTS_URL).flush({ totalResults: 17 });
    httpMock.expectOne(SERVICE_OFFERINGS_COUNTS_URL).flush({ totalResults: 42 });
    httpMock.expectOne(SERVICE_PLANS_COUNTS_URL).flush({ totalResults: 87 });
    httpMock.expectOne(SERVICE_BROKERS_COUNTS_URL).flush({ totalResults: 5 });
    await promise;
    expect(service.serviceInstancesCount()).toBe(17);
    expect(service.serviceOfferingsCount()).toBe(42);
    expect(service.servicePlansCount()).toBe(87);
    expect(service.serviceBrokersCount()).toBe(5);
    expect(service.isLoadingServicesCounts()).toBeFalsy();
    expect(service.servicesCountsLastFetched()).not.toBeNull();
  });

  it('loadServicesCounts() one failed call does not break the others', async () => {
    const promise = service.loadServicesCounts();
    httpMock.expectOne(SERVICE_INSTANCES_COUNTS_URL).flush({ totalResults: 17 });
    httpMock.expectOne(SERVICE_OFFERINGS_COUNTS_URL).error(new ErrorEvent('Network error'));
    httpMock.expectOne(SERVICE_PLANS_COUNTS_URL).flush({ totalResults: 87 });
    httpMock.expectOne(SERVICE_BROKERS_COUNTS_URL).flush({ totalResults: 5 });
    await promise;
    expect(service.serviceInstancesCount()).toBe(17);
    expect(service.serviceOfferingsCount()).toBe(0);
    expect(service.servicePlansCount()).toBe(87);
    expect(service.serviceBrokersCount()).toBe(5);
    const err = service.errors().find(e => e.resource === 'service-offerings-counts');
    expect(err).toBeDefined();
    expect(service.isLoadingServicesCounts()).toBeFalsy();
  });

  it('loadServicesCounts() returns Promise<void>, not Observable', () => {
    const result = service.loadServicesCounts();
    expect(result).toBeInstanceOf(Promise);
    httpMock.expectOne(SERVICE_INSTANCES_COUNTS_URL).flush({ totalResults: 0 });
    httpMock.expectOne(SERVICE_OFFERINGS_COUNTS_URL).flush({ totalResults: 0 });
    httpMock.expectOne(SERVICE_PLANS_COUNTS_URL).flush({ totalResults: 0 });
    httpMock.expectOne(SERVICE_BROKERS_COUNTS_URL).flush({ totalResults: 0 });
  });

  describe('services-cache accessors and setters', () => {
    it('serviceOfferingsAndPlans() returns null before any services-details fetch (cache cold)', () => {
      expect(service.serviceOfferingsAndPlans()).toBeNull();
    });

    it('serviceInstancesAndBrokers() returns null before any services-details fetch (cache cold)', () => {
      expect(service.serviceInstancesAndBrokers()).toBeNull();
    });

    it('setServiceOfferingsAndPlans() exposes the bundle on read', () => {
      const offerings = [{ guid: 'off-1', name: 'mysql' } as any];
      const plans = [{ guid: 'pl-1', name: 'small' } as any];
      service.setServiceOfferingsAndPlans(offerings, plans);
      const bundle = service.serviceOfferingsAndPlans();
      expect(bundle).not.toBeNull();
      expect(bundle!.offerings).toBe(offerings);
      expect(bundle!.plans).toBe(plans);
    });

    it('setServiceInstancesAndBrokers() exposes the bundle on read', () => {
      const instances = [{ guid: 'si-1', name: 'cache' } as any];
      const brokers = [{ guid: 'br-1', name: 'broker' } as any];
      service.setServiceInstancesAndBrokers(instances, brokers);
      const bundle = service.serviceInstancesAndBrokers();
      expect(bundle).not.toBeNull();
      expect(bundle!.instances).toBe(instances);
      expect(bundle!.brokers).toBe(brokers);
    });

    // servicesDetailsLastFetched now means "a full four-list load ran", so a
    // single-bundle write-back must not advertise one.
    it('a bundle write-back does not claim a full services-details load', () => {
      service.setServiceInstancesAndBrokers([{ guid: 'si-1' } as any], []);
      expect(service.servicesDetailsLastFetched()).toBeNull();
    });

    it('accessors return empty arrays (not null) when timestamp set but lists empty', () => {
      service.setServiceOfferingsAndPlans([], []);
      const bundle = service.serviceOfferingsAndPlans();
      expect(bundle).not.toBeNull();
      expect(bundle!.offerings).toEqual([]);
      expect(bundle!.plans).toEqual([]);
    });

    // Each bundle carries its own freshness stamp. Writing one must not make
    // the other read as a hot-but-empty cache — a consumer pre-seeding from
    // that would short-circuit its own fetch and render nothing (#5755).
    it('setServiceOfferingsAndPlans() leaves the instances bundle cold', () => {
      service.setServiceOfferingsAndPlans([{ guid: 'off-1' } as any], [{ guid: 'pl-1' } as any]);
      expect(service.serviceInstancesAndBrokers()).toBeNull();
    });

    it('setServiceInstancesAndBrokers() leaves the offerings bundle cold', () => {
      service.setServiceInstancesAndBrokers([{ guid: 'si-1' } as any], [{ guid: 'br-1' } as any]);
      expect(service.serviceOfferingsAndPlans()).toBeNull();
    });

    // A failed fetch is swallowed into { resources: [] }. Stamping the bundle
    // anyway published an empty-but-warm cache: consumers pre-seeded from it,
    // skipped their own fetch, and rendered an empty list until a reload —
    // with no toast, because the error only reaches errors() (#5755).
    it('leaves the instances bundle cold when the instances fetch fails', async () => {
      const done = service.loadServicesDetails();
      httpMock.expectOne(SERVICE_INSTANCES_FULL_URL).error(new ProgressEvent('network'));
      httpMock.expectOne(SERVICE_OFFERINGS_FULL_URL).flush({ resources: [{ guid: 'off-1' }] });
      httpMock.expectOne(SERVICE_PLANS_FULL_URL).flush({ resources: [] });
      httpMock.expectOne(SERVICE_BROKERS_FULL_URL).flush({ resources: [] });
      await done;

      // Cold → the next consumer refetches instead of pre-seeding from [].
      expect(service.serviceInstancesAndBrokers()).toBeNull();
      // The offerings half succeeded, so it stays warm.
      expect(service.serviceOfferingsAndPlans()).not.toBeNull();
    });

    it('a failed instances fetch does not wipe already-loaded instances', async () => {
      service.setServiceInstancesAndBrokers([{ guid: 'si-1' } as any], []);

      const done = service.loadServicesDetails();
      httpMock.expectOne(SERVICE_INSTANCES_FULL_URL).error(new ProgressEvent('network'));
      httpMock.expectOne(SERVICE_OFFERINGS_FULL_URL).flush({ resources: [] });
      httpMock.expectOne(SERVICE_PLANS_FULL_URL).flush({ resources: [] });
      httpMock.expectOne(SERVICE_BROKERS_FULL_URL).flush({ resources: [] });
      await done;

      expect(service.serviceInstances()).toHaveLength(1);
    });

    it('loadServicesDetails() still fetches when only the offerings bundle is warm', async () => {
      service.setServiceOfferingsAndPlans([{ guid: 'off-1' } as any], [{ guid: 'pl-1' } as any]);

      const done = service.loadServicesDetails();
      httpMock.expectOne(SERVICE_INSTANCES_FULL_URL).flush({ resources: [{ guid: 'si-1' }] });
      httpMock.expectOne(SERVICE_OFFERINGS_FULL_URL).flush({ resources: [] });
      httpMock.expectOne(SERVICE_PLANS_FULL_URL).flush({ resources: [] });
      httpMock.expectOne(SERVICE_BROKERS_FULL_URL).flush({ resources: [] });
      await done;

      expect(service.serviceInstancesAndBrokers()!.instances).toHaveLength(1);
    });
  });

  // Split loaders: each per-domain method (loadOrgs / loadApps / loadSpaces)
  // independently caches + dedupes so a consumer that only needs one
  // signal doesn't trigger the other two drains. loadDetails() composes
  // all three via merge; this section pins the per-domain behaviour and
  // the cache-coherence between split loaders and the orchestrator.
  describe('split per-domain loaders', () => {
    it('loadOrgs() fires only the orgs drain (no apps/spaces traffic)', async () => {
      const mockOrgs = [{ guid: 'org-1', cnsiGuid: 'test-cnsi-guid', name: 'Org', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' }];
      service.loadOrgs().subscribe();
      expect(service.isLoadingOrgs()).toBeTruthy();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.orgs()).toEqual(mockOrgs);
      expect(service.orgCount()).toBe(1);
      expect(service.orgsLastFetched()).not.toBeNull();
      expect(service.isLoadingOrgs()).toBeFalsy();
      // Other domains untouched
      expect(service.apps()).toEqual([]);
      expect(service.spaces()).toEqual([]);
      expect(service.appsLastFetched()).toBeNull();
      expect(service.spacesLastFetched()).toBeNull();
      httpMock.expectNone(APPS_FULL_URL);
      httpMock.expectNone(SPACES_FULL_URL);
    });

    it('records how long each drain took, latest run per drain, and nothing for a drain that failed', async () => {
      expect(service.drainDurationsMs()).toEqual({});
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
      await Promise.resolve();
      expect(Object.keys(service.drainDurationsMs())).toEqual(['orgs_drain']);
      expect(service.drainDurationsMs()['orgs_drain']).toBeGreaterThanOrEqual(0);

      service.refreshApps().subscribe();
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
      await Promise.resolve();
      expect(Object.keys(service.drainDurationsMs())).toEqual(['orgs_drain', 'apps_drain']);

      service.loadSpaces().subscribe();
      httpMock.expectOne(SPACES_FULL_URL).flush('x', { status: 500, statusText: 'err' });
      await Promise.resolve();
      expect(service.drainDurationsMs()).not.toHaveProperty('spaces_drain');
    });

    it('loadApps() fires only the apps drain', async () => {
      const mockApps = [{ guid: 'app-1', cnsiGuid: 'test-cnsi-guid', name: 'A', state: 'STARTED', orgGuid: '', spaceGuid: '', instances: 1, createdAt: '', updatedAt: '' }];
      service.loadApps().subscribe();
      expect(service.isLoadingApps()).toBeTruthy();
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: mockApps, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.apps()).toEqual(mockApps);
      expect(service.appCount()).toBe(1);
      expect(service.appsLastFetched()).not.toBeNull();
      httpMock.expectNone(ORGS_FULL_URL);
      httpMock.expectNone(SPACES_FULL_URL);
    });

    it('loadSpaces() fires only the spaces drain', async () => {
      const mockSpaces = [{ guid: 'sp-1', cnsiGuid: 'test-cnsi-guid', name: 'sp', orgGuid: 'org-1', createdAt: '', updatedAt: '' }];
      service.loadSpaces().subscribe();
      expect(service.isLoadingSpaces()).toBeTruthy();
      httpMock.expectOne(SPACES_FULL_URL).flush({ resources: mockSpaces, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.spaces()).toEqual(mockSpaces);
      expect(service.spacesLastFetched()).not.toBeNull();
      httpMock.expectNone(ORGS_FULL_URL);
      httpMock.expectNone(APPS_FULL_URL);
    });

    it('loadOrgCounts() adds the counts to the orgs, and does not hold up the orgs themselves', async () => {
      const row = (guid: string, counts = {}) => ({ guid, name: guid, ...counts }) as any;
      const page = (resources: any[]) => ({ resources, pagination: { totalResults: resources.length, totalPages: 1 } });
      service.loadOrgCounts().subscribe();
      service.loadOrgCounts().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush(page([row('a'), row('b')]));
      expect(service.orgs()).toEqual([row('a'), row('b')]);
      expect(service.isLoadingOrgs()).toBe(false);

      // An org deleted while the counts are on their way does not come back.
      service.removeOrg('b');
      httpMock.expectOne(ORGS_WITH_COUNTS_URL).flush(page([
        row('a', { spacesCount: 1, appsCount: 2 }), row('b', { spacesCount: 0, appsCount: 0 }),
      ]));
      expect(service.orgs()).toEqual([row('a', { spacesCount: 1, appsCount: 2 })]);

      service.loadOrgCounts().subscribe();
      httpMock.expectNone(ORGS_WITH_COUNTS_URL);
    });

    it('loadOrgCounts() keeps the orgs and records the error when the counts fail', () => {
      service.loadOrgCounts().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: [{ guid: 'a' }], pagination: { totalResults: 1, totalPages: 1 } });
      httpMock.expectOne(ORGS_WITH_COUNTS_URL).flush('x', { status: 500, statusText: 'err' });
      expect(service.orgs()).toHaveLength(1);
      expect(service.errors().map(e => e.resource)).toContain('orgs-full');
    });

    it('per-domain warm cache: a second loadOrgs() does NOT re-fetch', async () => {
      const mockOrgs = [{ guid: 'org-1', name: 'Org', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' }];
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      // Cache-hit path
      service.loadOrgs().subscribe();
      httpMock.expectNone(ORGS_FULL_URL);
    });

    it('loadDetails() after a warm loadOrgs() only re-fetches apps + spaces', async () => {
      // Verifies cache coherence between the split loader and the
      // orchestrator: orgs already populated → orgs drain skipped, only
      // apps + spaces fire. Lets a route that pre-warmed one domain
      // (e.g. cf-orgs list) avoid redundant fetches when a later route
      // calls loadDetails() for the full picture.
      const mockOrgs = [{ guid: 'org-1', name: 'Org', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' }];
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();

      service.loadDetails().subscribe();
      // Only apps + spaces drains fire — orgs is cache-hit inside loadDetails
      httpMock.expectNone(ORGS_FULL_URL);
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
      httpMock.expectOne(SPACES_FULL_URL).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
      await Promise.resolve();
      expect(service.detailsLastFetched()).not.toBeNull();
    });

    it('in-flight dedup is per-domain: two concurrent loadOrgs() share one drain', () => {
      service.loadOrgs().subscribe();
      service.loadOrgs().subscribe();
      // Single HTTP fires; the second subscriber attaches to the same in-flight
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } });
    });
  });

  describe('staleness + refresh + cascade (Phase 1)', () => {
    const mockOrgs = [{ guid: 'org-1', name: 'Org', status: 'active', labels: {}, annotations: {}, createdAt: '', updatedAt: '' }];
    const mockApps = [{ guid: 'app-1', cnsiGuid: 'test-cnsi-guid', name: 'A', state: 'STARTED', orgGuid: '', spaceGuid: '', instances: 1, createdAt: '', updatedAt: '' }];
    const mockSpaces = [{ guid: 'sp-1', cnsiGuid: 'test-cnsi-guid', name: 'sp', orgGuid: 'org-1', createdAt: '', updatedAt: '' }];

    it('stale signals default false', () => {
      expect(service.orgsStale()).toBe(false);
      expect(service.appsStale()).toBe(false);
      expect(service.spacesStale()).toBe(false);
      expect(service.serviceInstancesStale()).toBe(false);
      expect(service.serviceOfferingsStale()).toBe(false);
      expect(service.servicePlansStale()).toBe(false);
      expect(service.serviceBrokersStale()).toBe(false);
      expect(service.serviceCredentialBindingsStale()).toBe(false);
    });

    it('markStale flips the matching slice', () => {
      service.markStale('orgs');
      expect(service.orgsStale()).toBe(true);
      expect(service.appsStale()).toBe(false);
      service.markStale('apps');
      expect(service.appsStale()).toBe(true);
    });

    // Entity-delete cascades (org/space/app/serviceInstance/serviceBinding
    // .delete) moved to EntityDeleteController (relation-graph derived) and are
    // covered by entity-delete.controller.spec + affected-slices.spec. The
    // applyCascade path still serves the surviving create/update + route-unmap
    // cascades:
    it('applyCascade("route.delete") marks apps stale (route unmap cascade)', () => {
      service.applyCascade('route.delete');
      expect(service.appsStale()).toBe(true);
    });

    it('applyCascade("serviceBinding.create") marks apps+serviceInstances stale', () => {
      service.applyCascade('serviceBinding.create');
      expect(service.appsStale()).toBe(true);
      expect(service.serviceInstancesStale()).toBe(true);
    });

    it('loadOrgs() refetches when stale even with warm cache', async () => {
      // Warm the cache first
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.orgsLastFetched()).not.toBeNull();

      // Mark stale — next loadOrgs() should refetch
      service.markStale('orgs');
      expect(service.orgsStale()).toBe(true);
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      // Refetch clears stale
      expect(service.orgsStale()).toBe(false);
    });

    it('loadDetails() refetches when any slice is stale', async () => {
      // Warm cache
      service.loadDetails().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: mockApps, pagination: { totalResults: 1, totalPages: 1 } });
      httpMock.expectOne(SPACES_FULL_URL).flush({ resources: mockSpaces, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      // Mark just apps stale → loadDetails sees anyStale=true → bypasses cache.
      // Inner loadX calls then re-evaluate: only apps re-fetches (the others
      // remain non-stale with warm caches).
      service.markStale('apps');
      service.loadDetails().subscribe();
      httpMock.expectNone(ORGS_FULL_URL);
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: mockApps, pagination: { totalResults: 1, totalPages: 1 } });
      httpMock.expectNone(SPACES_FULL_URL);
      await Promise.resolve();
      expect(service.appsStale()).toBe(false);
    });

    it('refreshOrgs() fires unconditionally and clears stale', async () => {
      // Cold start — no prior load
      service.refreshOrgs().subscribe();
      httpMock.expectOne(ORGS_WITH_COUNTS_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.orgs()).toEqual(mockOrgs);
      expect(service.orgsLastFetched()).not.toBeNull();

      // Warm cache — refreshOrgs() still fires (no cache check)
      service.refreshOrgs().subscribe();
      httpMock.expectOne(ORGS_WITH_COUNTS_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
    });

    it('refreshOrgs() clears _orgsStale on success', async () => {
      service.markStale('orgs');
      expect(service.orgsStale()).toBe(true);
      service.refreshOrgs().subscribe();
      httpMock.expectOne(ORGS_WITH_COUNTS_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.orgsStale()).toBe(false);
    });

    it('refreshDetails() fires all three drains in parallel', async () => {
      service.refreshDetails().subscribe();
      httpMock.expectOne(ORGS_WITH_COUNTS_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: mockApps, pagination: { totalResults: 1, totalPages: 1 } });
      httpMock.expectOne(SPACES_FULL_URL).flush({ resources: mockSpaces, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      expect(service.orgs()).toEqual(mockOrgs);
      expect(service.apps()).toEqual(mockApps);
      expect(service.spaces()).toEqual(mockSpaces);
    });

    it('two concurrent refreshOrgs() fire two HTTP requests (no coalesce)', () => {
      service.refreshOrgs().subscribe();
      service.refreshOrgs().subscribe();
      // Two independent fetches — refresh is an explicit user action and we
      // don't coalesce. Last-write-wins on the signal is acceptable.
      const reqs = httpMock.match(ORGS_WITH_COUNTS_URL);
      expect(reqs.length).toBe(2);
      reqs.forEach(r => r.flush({ resources: [], pagination: { totalResults: 0, totalPages: 1 } }));
    });

    it('cache-hit path stays cache-hit when not stale (no behavior change for happy path)', async () => {
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: mockOrgs, pagination: { totalResults: 1, totalPages: 1 } });
      await Promise.resolve();
      // Not stale → second loadOrgs() short-circuits
      service.loadOrgs().subscribe();
      httpMock.expectNone(ORGS_FULL_URL);
    });
  });

  describe('local-cache patch helpers (Phase 2)', () => {
    const orgA = { guid: 'a', name: 'A' } as any;
    const orgB = { guid: 'b', name: 'B' } as any;
    const spA = { guid: 'sp-a', name: 'sa' } as any;
    const appA = { guid: 'app-a', name: 'A' } as any;
    const siA = { guid: 'si-a', name: 'mydb' } as any;

    it('removeOrg drops the matching guid + decrements orgCount', async () => {
      service.loadOrgs().subscribe();
      httpMock.expectOne(ORGS_FULL_URL).flush({ resources: [orgA, orgB], pagination: { totalResults: 2, totalPages: 1 } });
      await Promise.resolve();
      expect(service.orgs().length).toBe(2);
      expect(service.orgCount()).toBe(2);
      service.removeOrg('a');
      expect(service.orgs().map(o => o.guid)).toEqual(['b']);
      expect(service.orgCount()).toBe(1);
    });

    it('removeOrg is idempotent — absent guid is a no-op', () => {
      service.removeOrg('nonexistent');  // no throw
      expect(service.orgs()).toEqual([]);
      expect(service.orgCount()).toBe(0);
    });

    it('addOrg appends new guid; replaces existing guid', () => {
      service.addOrg(orgA);
      expect(service.orgs().map(o => o.guid)).toEqual(['a']);
      expect(service.orgCount()).toBe(1);
      service.addOrg({ guid: 'a', name: 'A renamed' } as any);
      expect(service.orgs()).toHaveLength(1);
      expect(service.orgs()[0].name).toBe('A renamed');
    });

    it('updateOrg merges by guid; misses are no-op', () => {
      service.addOrg(orgA);
      service.updateOrg('a', { name: 'A renamed' });
      expect(service.orgs()[0].name).toBe('A renamed');
      service.updateOrg('absent', { name: 'X' });  // no throw, no change
      expect(service.orgs()[0].name).toBe('A renamed');
    });

    it('removeSpace / addSpace / updateSpace work', () => {
      service.addSpace(spA);
      expect(service.spaces().map(s => s.guid)).toEqual(['sp-a']);
      service.updateSpace('sp-a', { name: 'sa-renamed' } as any);
      expect(service.spaces()[0].name).toBe('sa-renamed');
      service.removeSpace('sp-a');
      expect(service.spaces()).toEqual([]);
    });

    it('removeApp / addApp / updateApp work + appCount tracked', () => {
      service.addApp(appA);
      expect(service.apps()).toHaveLength(1);
      expect(service.appCount()).toBe(1);
      service.updateApp('app-a', { name: 'A renamed' } as any);
      expect(service.apps()[0].name).toBe('A renamed');
      service.removeApp('app-a');
      expect(service.apps()).toEqual([]);
      expect(service.appCount()).toBe(0);
    });

    describe('recentApps follows the app mutators (#6021)', () => {
      const older = { guid: 'app-old', name: 'old', state: 'STARTED', updatedAt: '2026-01-01T00:00:00Z' } as any;
      const newer = { guid: 'app-new', name: 'new', state: 'STARTED', updatedAt: '2026-02-01T00:00:00Z' } as any;

      // Warm recentApps the way the home card does: load()'s ?return=recent
      // call, newest first.
      async function warmRecent(apps: any[]): Promise<void> {
        service.load().subscribe();
        httpMock.expectOne(ORGS_URL).flush({ resources: [], totalResults: 0 });
        httpMock.expectOne(APPS_URL).flush({ resources: apps, totalResults: apps.length });
        httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
        await Promise.resolve();
      }

      it('updateApp patches the recent entry and moves it to the top', async () => {
        await warmRecent([newer, older]);
        service.updateApp('app-old', { state: 'STOPPED', updatedAt: '2026-03-01T00:00:00Z' });
        expect(service.recentApps().map(a => `${a.guid}:${a.state}`))
          .toEqual(['app-old:STOPPED', 'app-new:STARTED']);
      });

      it('removeApp drops the app from recentApps', async () => {
        await warmRecent([newer, older]);
        service.removeApp('app-new');
        expect(service.recentApps().map(a => a.guid)).toEqual(['app-old']);
      });

      it('addApp puts the new app at the top of recentApps', async () => {
        await warmRecent([older]);
        service.addApp(newer);
        expect(service.recentApps().map(a => a.guid)).toEqual(['app-new', 'app-old']);
      });

      it('recentApps stays capped at the ten the backend returns', async () => {
        const ten = Array.from({ length: 10 }, (_, i) =>
          ({ guid: `app-${i}`, name: `${i}`, state: 'STARTED', updatedAt: `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00Z` }));
        await warmRecent(ten);
        service.addApp(newer);
        expect(service.recentApps()).toHaveLength(10);
        expect(service.recentApps()[0].guid).toBe('app-new');
        expect(service.recentApps().some(a => a.guid === 'app-9')).toBe(false);
      });

      it('updateApp of an app only in the full list joins recentApps', async () => {
        await warmRecent([newer]);
        service.refreshApps().subscribe();
        httpMock.expectOne(APPS_FULL_URL).flush({ resources: [newer, older], pagination: { totalResults: 2, totalPages: 1 } });
        await Promise.resolve();
        service.updateApp('app-old', { updatedAt: '2026-03-01T00:00:00Z' });
        expect(service.recentApps().map(a => a.guid)).toEqual(['app-old', 'app-new']);
      });

      it('updateApp of an app outside the recent list leaves the list alone', async () => {
        await warmRecent([newer]);
        service.updateApp('app-unknown', { state: 'STOPPED' });
        expect(service.recentApps().map(a => a.guid)).toEqual(['app-new']);
      });

      // The full drain is the newer truth: app-old was deleted, app-new was
      // renamed and stopped, app-newest was created elsewhere.
      const newest = { guid: 'app-newest', name: 'newest', state: 'STARTED', updatedAt: '2026-04-01T00:00:00Z' } as any;
      const changed = [{ ...newer, name: 'renamed', state: 'STOPPED' }, newest];
      const recentOf = () => service.recentApps().map(a => `${a.guid}:${a.name}:${a.state}`);

      it('refreshApps rebuilds recentApps from the new app list', async () => {
        await warmRecent([newer, older]);
        service.refreshApps().subscribe();
        httpMock.expectOne(APPS_FULL_URL).flush({ resources: changed, pagination: { totalResults: 2, totalPages: 1 } });
        await Promise.resolve();
        expect(recentOf()).toEqual(['app-newest:newest:STARTED', 'app-new:renamed:STOPPED']);
      });

      it('loadApps rebuilds recentApps from the new app list', async () => {
        await warmRecent([newer, older]);
        service.loadApps().subscribe();
        httpMock.expectOne(APPS_FULL_URL).flush({ resources: changed, pagination: { totalResults: 2, totalPages: 1 } });
        await Promise.resolve();
        expect(recentOf()).toEqual(['app-newest:newest:STARTED', 'app-new:renamed:STOPPED']);
      });

      it('removeApp refills recentApps from the full list', async () => {
        const eleven = Array.from({ length: 11 }, (_, i) =>
          ({ guid: `app-${i}`, name: `${i}`, state: 'STARTED', updatedAt: `2026-01-${String(20 - i).padStart(2, '0')}T00:00:00Z` }));
        await warmRecent(eleven.slice(0, 10));
        service.refreshApps().subscribe();
        httpMock.expectOne(APPS_FULL_URL).flush({ resources: eleven, pagination: { totalResults: 11, totalPages: 1 } });
        await Promise.resolve();
        service.removeApp('app-0');
        expect(service.recentApps().map(a => a.guid))
          .toEqual(eleven.slice(1).map(a => a.guid));
      });
    });

    it('removeServiceInstance / addServiceInstance / updateServiceInstance work + count tracked', () => {
      service.addServiceInstance(siA);
      expect(service.serviceInstances()).toHaveLength(1);
      expect(service.serviceInstancesCount()).toBe(1);
      service.updateServiceInstance('si-a', { name: 'renamed' } as any);
      expect(service.serviceInstances()[0].name).toBe('renamed');
      service.removeServiceInstance('si-a');
      expect(service.serviceInstances()).toEqual([]);
      expect(service.serviceInstancesCount()).toBe(0);
    });
  });

  describe('transient retry + cold cache on failure (#5577)', () => {
    afterEach(() => vi.useRealTimers());

    const orgPage = { resources: [{ guid: 'o1', name: 'Org One', cnsiGuid: 'test-cnsi-guid' }], pagination: { totalResults: 1, totalPages: 1 } };
    const emptyPage = { resources: [], pagination: { totalResults: 0, totalPages: 1 } };

    it('loadOrgs() retries a transient 502 page fetch (500ms backoff) and succeeds', async () => {
      vi.useFakeTimers();
      const done = firstValueFrom(service.loadOrgs());
      httpMock.expectOne(ORGS_FULL_URL).flush('bad gateway', { status: 502, statusText: 'Bad Gateway' });
      await vi.advanceTimersByTimeAsync(500);
      httpMock.expectOne(ORGS_FULL_URL).flush(orgPage);
      await done;
      expect(service.orgs()).toHaveLength(1);
      expect(service.orgsLastFetched()).not.toBeNull();
      expect(service.errors()).toEqual([]);
    });

    it('loadOrgs() does NOT retry a non-transient 404', async () => {
      const done = firstValueFrom(service.loadOrgs());
      httpMock.expectOne(ORGS_FULL_URL).flush('not found', { status: 404, statusText: 'Not Found' });
      await done;
      httpMock.expectNone(ORGS_FULL_URL);
      expect(service.errors().some(e => e.resource === 'orgs-full')).toBeTruthy();
      expect(service.orgsLastFetched()).toBeNull();
    });

    it('loadOrgs() gives up after 2 retries; cache stays cold and the stale flag survives', async () => {
      vi.useFakeTimers();
      service.markStale('orgs');
      const done = firstValueFrom(service.loadOrgs());
      httpMock.expectOne(ORGS_FULL_URL).flush('x', { status: 503, statusText: 'Service Unavailable' });
      await vi.advanceTimersByTimeAsync(500);
      httpMock.expectOne(ORGS_FULL_URL).flush('x', { status: 503, statusText: 'Service Unavailable' });
      await vi.advanceTimersByTimeAsync(1000);
      httpMock.expectOne(ORGS_FULL_URL).flush('x', { status: 503, statusText: 'Service Unavailable' });
      await done;
      expect(service.orgsLastFetched()).toBeNull();
      expect(service.orgsStale()).toBeTruthy();
      expect(service.errors().some(e => e.resource === 'orgs-full')).toBeTruthy();
      // Cache is still cold — the next read refetches instead of serving the failure.
      const again = firstValueFrom(service.loadOrgs());
      httpMock.expectOne(ORGS_FULL_URL).flush(orgPage);
      await again;
      expect(service.orgsLastFetched()).not.toBeNull();
      expect(service.orgsStale()).toBeFalsy();
    });

    it('retries when Jetstream classifies the failure unreachable, regardless of status', async () => {
      vi.useFakeTimers();
      const done = firstValueFrom(service.loadSpaces());
      httpMock.expectOne(SPACES_FULL_URL).flush('route flap', {
        status: 404, statusText: 'Not Found', headers: { 'X-Stratos-Error-Reason': 'unreachable' },
      });
      await vi.advanceTimersByTimeAsync(500);
      httpMock.expectOne(SPACES_FULL_URL).flush(emptyPage);
      await done;
      expect(service.spacesLastFetched()).not.toBeNull();
    });

    it('loadDetails() partial failure: only the failed domain refetches on the next call', async () => {
      const first = firstValueFrom(service.loadDetails());
      httpMock.expectOne(ORGS_FULL_URL).flush(orgPage);
      httpMock.expectOne(SPACES_FULL_URL).flush({ resources: [{ guid: 's1', name: 'Sp', cnsiGuid: 'test-cnsi-guid' }], pagination: { totalResults: 1, totalPages: 1 } });
      // 500 is a real CF answer, not transient — no retry.
      httpMock.expectOne(APPS_FULL_URL).flush('boom', { status: 500, statusText: 'Server Error' });
      await first;
      expect(service.appsLastFetched()).toBeNull();
      expect(service.orgsLastFetched()).not.toBeNull();

      const second = firstValueFrom(service.loadDetails());
      httpMock.expectNone(ORGS_FULL_URL);
      httpMock.expectNone(SPACES_FULL_URL);
      httpMock.expectOne(APPS_FULL_URL).flush({ resources: [{ guid: 'a1', name: 'App', cnsiGuid: 'test-cnsi-guid', state: 'STARTED' }], pagination: { totalResults: 1, totalPages: 1 } });
      await second;
      expect(service.appsLastFetched()).not.toBeNull();
      expect(service.apps()).toHaveLength(1);
    });

    it('a successful drain clears the slice errors recorded by an earlier failure', async () => {
      const failed = firstValueFrom(service.loadOrgs());
      httpMock.expectOne(ORGS_FULL_URL).flush('boom', { status: 500, statusText: 'Server Error' });
      await failed;
      expect(service.errors().some(e => e.resource === 'orgs-full')).toBeTruthy();

      const retried = firstValueFrom(service.loadOrgs());
      httpMock.expectOne(ORGS_FULL_URL).flush(orgPage);
      await retried;
      expect(service.errors().some(e => e.resource === 'orgs-full')).toBeFalsy();
    });

    it('load() with a failed sub-request does not stamp lastFetched (cache stays cold)', async () => {
      const p = firstValueFrom(service.load());
      httpMock.expectOne(ORGS_URL).flush('x', { status: 500, statusText: 'Server Error' });
      httpMock.expectOne(APPS_URL).flush({ resources: [], totalResults: 0 });
      httpMock.expectOne(ROUTES_URL).flush({ totalResults: 0 });
      await p;
      expect(service.lastFetched()).toBeNull();
    });
  });
});
