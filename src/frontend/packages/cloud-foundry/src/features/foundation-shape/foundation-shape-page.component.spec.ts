import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ConfirmationDialogService, EndpointsSignalService } from '@stratosui/core';
import { EndpointModel } from '@stratosui/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EndpointDataRegistry } from '../../services/endpoint-data/endpoint-data.registry';
import { FoundationShapePageComponent } from './foundation-shape-page.component';
import {
  MeasuredBindings,
  MeasuredEcosystem,
  MeasuredEnvironment,
  MeasuredLifecycle,
  MeasuredQuotas,
  MeasuredRoles,
  MeasuredRoutes,
  MeasuredTotals,
  MeasuredUserKinds,
  ShapeMeasureService,
} from './shape-measure.service';
import { MeasuredTimings } from './shape-timings';
import { app, binding, org, serviceInstance, space, user } from './testing/entity-builders';

// jsdom cannot exercise the real workbook writer; the mock records the sheets it was handed.
const writeXlsxMock = vi.hoisted(() =>
  vi.fn((_sheets: { sheet: string; data: unknown[][] }[], _options?: { worker?: boolean }) => ({ toFile: vi.fn(() => Promise.resolve()) })));
vi.mock('write-excel-file/browser', () => ({ default: writeXlsxMock }));

const cfEndpoint = { guid: 'cf-1', name: 'My Cloud Foundry', cnsi_type: 'cf' } as EndpointModel;
const adminCfEndpoint = {
  guid: 'cf-1',
  name: 'My Cloud Foundry',
  cnsi_type: 'cf',
  user: { guid: 'u1', name: 'admin', admin: true },
} as EndpointModel;
const nonCfEndpoint = { guid: 'k8s-1', name: 'My Kube', cnsi_type: 'k8s' } as EndpointModel;

// Returns the button the selector matches; throws when the page did not render it.
function findButton(root: HTMLElement, selector: string): HTMLButtonElement {
  const found = root.querySelector<HTMLButtonElement>(selector);
  if (!found) {
    throw new Error(`no button matches ${selector}`);
  }
  return found;
}

/** Writable-signal stand-in for the EndpointDataService surface the page reads. */
const fakeDataService = () => ({
  lastFetched: signal<Date | null>(new Date('2026-08-01T10:00:00Z')),
  orgs: signal([org('o1'), org('o2')]),
  spaces: signal([space('s1', 'o1'), space('s2', 'o1')]),
  apps: signal([
    app('a1', { spaceGuid: 's1', orgGuid: 'o1', memory: 256, diskQuota: 1024, stackName: 'cflinuxfs4' }),
  ]),
  orgCount: signal(2),
  appCount: signal(1),
  routeCount: signal(5),
  serviceInstancesCount: signal(3),
  serviceOfferingsCount: signal(4),
  servicePlansCount: signal(6),
  serviceBrokersCount: signal(1),
  orgsLastFetched: signal<Date | null>(new Date('2026-08-01T10:00:00Z')),
  appsLastFetched: signal<Date | null>(new Date('2026-08-01T10:00:00Z')),
  spacesLastFetched: signal<Date | null>(new Date('2026-08-01T10:00:00Z')),
  servicesCountsLastFetched: signal<Date | null>(new Date('2026-08-01T10:00:00Z')),
  servicesDetailsLastFetched: signal<Date | null>(null),
  serviceInstances: signal([serviceInstance('si1', 's1')]),
  serviceCredentialBindings: signal([binding('b1', 'a1', 'si1')]),
  orgsStale: signal(false),
  appsStale: signal(false),
  spacesStale: signal(false),
  isLoadingDetails: signal(false),
  drainDurationsMs: signal<Record<string, number>>({}),
});

describe('FoundationShapePageComponent', () => {
  let fixture: ComponentFixture<FoundationShapePageComponent>;
  let component: FoundationShapePageComponent;
  let services: Map<string, ReturnType<typeof fakeDataService>>;
  let registry: { acquire: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };
  let endpoints: ReturnType<typeof signal<EndpointModel[]>>;
  let measure: {
    totals: ReturnType<typeof signal<ReadonlyMap<string, MeasuredTotals>>>;
    ecosystem: ReturnType<typeof signal<ReadonlyMap<string, MeasuredEcosystem>>>;
    roles: ReturnType<typeof signal<ReadonlyMap<string, MeasuredRoles>>>;
    bindings: ReturnType<typeof signal<ReadonlyMap<string, MeasuredBindings>>>;
    environment: ReturnType<typeof signal<ReadonlyMap<string, MeasuredEnvironment>>>;
    timings: ReturnType<typeof signal<ReadonlyMap<string, MeasuredTimings>>>;
    operations: ReturnType<typeof signal<ReadonlyMap<string, Record<string, number>>>>;
    timingsCost: () => string;
    measureTimings: ReturnType<typeof vi.fn>;
    routes: ReturnType<typeof signal<ReadonlyMap<string, MeasuredRoutes>>>;
    lifecycle: ReturnType<typeof signal<ReadonlyMap<string, MeasuredLifecycle>>>;
    quotas: ReturnType<typeof signal<ReadonlyMap<string, MeasuredQuotas>>>;
    userKinds: ReturnType<typeof signal<ReadonlyMap<string, MeasuredUserKinds>>>;
    quotasCost: () => string;
    userKindsCost: () => string;
    measureQuotas: ReturnType<typeof vi.fn>;
    measureUserKinds: ReturnType<typeof vi.fn>;
    inFlight: ReturnType<typeof signal<ReadonlySet<string>>>;
    totalsCost: () => string;
    ecosystemCost: () => string;
    rolesCost: () => string;
    bindingsCost: () => string;
    environmentCost: () => string;
    routesCost: () => string;
    measureRoutes: ReturnType<typeof vi.fn>;
    measureLifecycle: ReturnType<typeof vi.fn>;
    lifecycleCost: () => string;
    measureBindings: ReturnType<typeof vi.fn>;
    measureEnvironment: ReturnType<typeof vi.fn>;
    measureTotals: ReturnType<typeof vi.fn>;
    measureEcosystem: ReturnType<typeof vi.fn>;
    measureRoles: ReturnType<typeof vi.fn>;
  };
  // Returns the fake data service the page acquired for this endpoint; throws
  // when the page never acquired one.
  const dataService = (guid: string): ReturnType<typeof fakeDataService> => {
    const svc = services.get(guid);
    if (!svc) {
      throw new Error(`no data service was acquired for ${guid}`);
    }
    return svc;
  };
  /** Records the confirm config and lets a test decide whether the user confirms. */
  let confirmed: { config: { title: string; message: string } | null; accept: boolean };

  beforeEach(async () => {
    services = new Map();
    registry = {
      acquire: vi.fn((guid: string) => {
        if (!services.has(guid)) {
          services.set(guid, fakeDataService());
        }
        return services.get(guid);
      }),
      release: vi.fn(),
    };
    measure = {
      totals: signal<ReadonlyMap<string, MeasuredTotals>>(new Map()),
      ecosystem: signal<ReadonlyMap<string, MeasuredEcosystem>>(new Map()),
      roles: signal<ReadonlyMap<string, MeasuredRoles>>(new Map()),
      bindings: signal<ReadonlyMap<string, MeasuredBindings>>(new Map()),
      environment: signal<ReadonlyMap<string, MeasuredEnvironment>>(new Map()),
      timings: signal<ReadonlyMap<string, MeasuredTimings>>(new Map()),
      operations: signal<ReadonlyMap<string, Record<string, number>>>(new Map()),
      timingsCost: () => '50 sequential requests, plus 1 request for the page document',
      measureTimings: vi.fn(),
      routes: signal<ReadonlyMap<string, MeasuredRoutes>>(new Map()),
      lifecycle: signal<ReadonlyMap<string, MeasuredLifecycle>>(new Map()),
      quotas: signal<ReadonlyMap<string, MeasuredQuotas>>(new Map()),
      userKinds: signal<ReadonlyMap<string, MeasuredUserKinds>>(new Map()),
      quotasCost: () => '2 requests, usage from the apps loaded',
      userKindsCost: () => '1 request per 500 users, from the CF API (UAA is not read)',
      measureQuotas: vi.fn(),
      measureUserKinds: vi.fn(),
      inFlight: signal<ReadonlySet<string>>(new Set()),
      totalsCost: () => '8 requests',
      ecosystemCost: () => '2 requests',
      rolesCost: () => '1 request',
      bindingsCost: () => '1 request per 500 app bindings',
      environmentCost: () => 'up to 6 requests (5 timed)',
      routesCost: () => '1 request for routes, plus 1 per 500 domains',
      measureRoutes: vi.fn(),
      measureLifecycle: vi.fn(),
      lifecycleCost: () => '2 requests per 500 apps',
      measureBindings: vi.fn(),
      measureEnvironment: vi.fn(),
      measureTotals: vi.fn(),
      measureEcosystem: vi.fn(),
      measureRoles: vi.fn(),
    };
    confirmed = { config: null, accept: true };

    await TestBed.configureTestingModule({
      imports: [FoundationShapePageComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: EndpointsSignalService,
          useValue: { connectedEndpoints: (endpoints = signal<EndpointModel[]>([cfEndpoint, nonCfEndpoint])) },
        },
        { provide: EndpointDataRegistry, useValue: registry },
        { provide: ShapeMeasureService, useValue: measure },
        {
          provide: ConfirmationDialogService,
          useValue: {
            open: (config: { title: string; message: string }, doFn: () => void) => {
              confirmed.config = config;
              if (confirmed.accept) {
                doFn();
              }
            },
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FoundationShapePageComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('lists the CF endpoints in name order, numbers compared across separators', () => {
    endpoints.set(['dup4', 'dup 3', 'dup2'].map(name => ({ guid: name, name, cnsi_type: 'cf' }) as EndpointModel));
    expect(component.cfEndpoints().map(ep => ep.name)).toEqual(['dup2', 'dup 3', 'dup4']);
  });

  it('acquires a data service per connected CF endpoint and skips non-CF', () => {
    expect(registry.acquire).toHaveBeenCalledTimes(1);
    expect(registry.acquire).toHaveBeenCalledWith('cf-1');
  });

  it('releases acquired services on destroy', () => {
    fixture.destroy();
    expect(registry.release).toHaveBeenCalledWith('cf-1');
  });

  it('derives the session shape from the registry signals', () => {
    const section = component.sections()[0];
    expect(section.guid).toBe('cf-1');
    expect(section.name).toBe('My Cloud Foundry');
    expect(section.shape.distributions.spaces_per_org).toMatchObject({ n: 2, sum: 2, zeros: 1 });
    expect(section.shape.composition.stacks_pinned_by_apps).toEqual({ cflinuxfs4: 1 });
  });

  it('reports totals from the fast counts and the drained spaces list', () => {
    const section = component.sections()[0];
    expect(section.totals).toMatchObject({ orgs: 2, apps: 1, routes: 5, spaces: 2, serviceBrokers: 1 });
  });

  it('renders the endpoint name', () => {
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('My Cloud Foundry');
  });

  it('always shows all three concentration tiles, naming the missing ones', async () => {
    const withData = component.concentrationTiles(component.sections()[0]);
    expect(withData).toHaveLength(3);
    expect(withData.every(tile => tile.headline !== null)).toBe(true);

    const svc = dataService('cf-1');
    svc.apps.set([]);
    await fixture.whenStable();
    const withoutApps = component.concentrationTiles(component.sections()[0]);
    expect(withoutApps).toHaveLength(3);
    // apps-based tiles lose their headline but stay visible
    expect(withoutApps.filter(tile => tile.headline === null)).toHaveLength(2);
    const rendered = (fixture.nativeElement as HTMLElement).querySelector('[data-test="shape-concentration"]');
    expect(rendered?.textContent).toContain('no data');
  });

  it('renders app state as one segment per actual state, all summing to 100%', () => {
    const parts = component.appStateParts(component.sections()[0]);
    expect(parts).toEqual([{ label: 'STARTED', value: 1 }]);
  });

  it('shows apps by route count as a share bar', () => {
    expect(component.appRouteParts(component.sections()[0])).toEqual([
      { label: 'no routes', value: 1 },
      { label: 'one route', value: 0 },
      { label: 'two or more', value: 0 },
    ]);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Apps by route count');
  });

  it('flags never-loaded drains as null spaces total, distinct from empty', async () => {
    const svc = dataService('cf-1');
    svc.spaces.set([]);
    svc.spacesLastFetched.set(null);
    await fixture.whenStable();
    expect(component.sections()[0].totals.spaces).toBeNull();
  });

  it('shows dashes, not zeros, when the fast counts never loaded', async () => {
    const svc = dataService('cf-1');
    svc.lastFetched.set(null);
    await fixture.whenStable();
    const totals = (fixture.nativeElement as HTMLElement).querySelector('[data-test="shape-totals"]');
    expect(totals?.textContent).not.toContain('0 orgs');
    expect(totals?.textContent).toContain('— orgs');
  });

  it('shows dashes for service counts until their own counts fetch lands', async () => {
    const svc = dataService('cf-1');
    svc.servicesCountsLastFetched.set(null);
    await fixture.whenStable();
    const totals = (fixture.nativeElement as HTMLElement).querySelector('[data-test="shape-totals"]');
    expect(totals?.textContent).toContain('— brokers');
    expect(totals?.textContent).toContain('2 orgs');
  });

  describe('measure on demand', () => {
    it('states each block cost before it runs', () => {
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('8 requests');
      expect(text).toContain('2 requests');
    });

    it('starts a totals measurement for the section endpoint on click', async () => {
      findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-totals"]').click();
      await fixture.whenStable();
      expect(measure.measureTotals).toHaveBeenCalledWith('cf-1');
    });

    it('states the cost of the bindings and environment measurements', () => {
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('1 request per 500 app bindings');
      expect(text).toContain('up to 6 requests (5 timed)');
    });

    it('starts the bindings and environment measurements for the section endpoint', async () => {
      findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-bindings"]').click();
      findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-environment"]').click();
      await fixture.whenStable();
      expect(measure.measureBindings).toHaveBeenCalledWith('cf-1');
      expect(measure.measureEnvironment).toHaveBeenCalledWith('cf-1');
    });

    it('states the routes cost and starts the measurement for the section endpoint', async () => {
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('1 request for routes, plus 1 per 500 domains');
      findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-routes"]').click();
      await fixture.whenStable();
      expect(measure.measureRoutes).toHaveBeenCalledWith('cf-1');
    });

    describe('backend cost baseline', () => {
      const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
      const query = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
      const measured: MeasuredTimings = {
        samples: 5,
        cspNonce: true,
        fetchedAt: new Date(),
        resources: {
          organizations: { scope: 'first_page', raw: { ms: 884, serverMs: 800 }, native: { ms: 13200, serverMs: 13000 } },
          routes: { scope: 'full_drain', raw: { ms: 400 }, native: { ms: 900 } },
        },
      };

      it('states the cost and starts the measurement for the section endpoint, for any user', async () => {
        expect(text()).toContain('50 sequential requests');
        findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-timings"]').click();
        await fixture.whenStable();
        expect(measure.measureTimings).toHaveBeenCalledWith('cf-1');
      });

      it('says a nonce comparison needs two exports around a server change', () => {
        expect(text()).toContain('compare two exports');
        expect(text()).toContain('CSP nonce');
      });

      it('shows paired bars hidden from assistive tech, with every number in the text', async () => {
        measure.timings.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        const row = query('[data-test="timing-row-organizations"]');
        expect(row?.textContent).toContain('raw 884 ms');
        expect(row?.textContent).toContain('native 13,200 ms');
        expect(row?.textContent).toContain('server 800 ms');
        expect(row?.querySelector('[aria-hidden="true"]')).not.toBeNull();
        expect(query('[data-test="timing-row-routes"]')?.textContent).toContain('wall-clock');
        expect(query('[data-test="measured-timings"]')?.textContent).toContain('median of 5');
        expect(query('[data-test="measured-timings"]')?.textContent).toContain('CSP nonce: yes');
      });

      it('shows the operation durations the page recorded and puts both in the export', async () => {
        measure.timings.set(new Map([['cf-1', measured]]));
        measure.operations.set(new Map([['cf-1', { totals: 80 }]]));
        dataService('cf-1').drainDurationsMs.set({ orgs_drain: 1234 });
        await fixture.whenStable();
        expect(query('[data-test="operation-durations"]')?.textContent).toContain('orgs drain 1,234 ms');
        expect(query('[data-test="operation-durations"]')?.textContent).toContain('totals 80 ms');
        const section = component.sections()[0];
        expect(component.exportPayload(section).timings).toMatchObject({
          samples: 5,
          csp_nonce: true,
          operations_ms: { orgs_drain: 1234, totals: 80 },
        });
      });

      it('puts the timings in the named export too', async () => {
        endpoints.set([adminCfEndpoint]);
        measure.timings.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        expect(component.detailPayload(component.sections()[0])?.timings?.resources?.['routes']).toMatchObject({ raw_ms: 400 });
      });
    });

    describe('with routes measured', () => {
      const measured: MeasuredRoutes = {
        domains: [
          { guid: 'd1', name: 'apps.example.com', scope: 'shared', routes: 3 },
          { guid: 'd2', name: 'corp.example.com', scope: 'private', routes: 1 },
        ],
        multiDestination: [{ guid: 'r4', url: 'r4.example.com', destinations: 3 }],
        byDestinations: { '0': 1, '1': 2, '2+': 1 },
        routeCount: 4,
        fetchedAt: new Date(),
      };
      const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';

      beforeEach(async () => {
        measure.routes.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
      });

      it('shows the anonymous views to everyone, without a domain name', () => {
        expect(text()).toContain('Routes per domain');
        expect(text()).toContain('Domains by scope');
        expect(text()).toContain('Routes by destinations');
        expect(text()).not.toContain('apps.example.com');
        expect(text()).not.toContain('r4.example.com');
      });

      it('names the domains and multi-destination routes to a CF admin', async () => {
        endpoints.set([adminCfEndpoint]);
        await fixture.whenStable();
        const boards = (fixture.nativeElement as HTMLElement).querySelector('[data-test="measured-route-boards"]');
        expect(boards?.textContent).toContain('apps.example.com');
        expect(boards?.textContent).toContain('r4.example.com');
      });

      it('puts the measurement in the anonymous and named exports', async () => {
        endpoints.set([adminCfEndpoint]);
        await fixture.whenStable();
        const section = component.sections()[0];
        expect(component.exportPayload(section).composition.domains_by_scope).toEqual({ shared: 1, private: 1 });
        expect(component.detailPayload(section)?.domains).toHaveLength(2);
      });
    });

    describe('app lifecycle', () => {
      const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
      const query = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
      const measured: MeasuredLifecycle = {
        apps: [
          { guid: 'a1', type: 'buildpack', pinned: true, stack: 'cflinuxfs4', buildpacks: [{ name: 'ruby_buildpack' }] },
          { guid: 'a2', type: 'buildpack', pinned: false, stack: 'cflinuxfs4', buildpacks: [{ name: 'https://git.example.com/bp.git' }] },
          { guid: 'a3', type: 'docker', pinned: false, buildpacks: [] },
        ],
        fetchedAt: new Date(),
      };
      const ecosystem: MeasuredEcosystem = {
        stacksDefined: ['cflinuxfs3', 'cflinuxfs4'],
        defaultStack: 'cflinuxfs4',
        buildpacksDefined: ['ruby_buildpack', 'go_buildpack', 'go_buildpack'],
        fetchedAt: new Date(),
      };

      it('states the cost and starts the measurement for the section endpoint', async () => {
        expect(text()).toContain('2 requests per 500 apps');
        findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-lifecycle"]').click();
        await fixture.whenStable();
        expect(measure.measureLifecycle).toHaveBeenCalledWith('cf-1');
      });

      it('shows the type split and pinned vs detected, and no custom buildpack URL to anyone', async () => {
        measure.lifecycle.set(new Map([['cf-1', measured]]));
        measure.ecosystem.set(new Map([['cf-1', ecosystem]]));
        await fixture.whenStable();
        const views = query('[data-test="measured-lifecycle"]')?.textContent ?? '';
        expect(views).toContain('buildpack 2');
        expect(views).toContain('docker 1');
        expect(views).toContain('pinned 1');
        expect(views).toContain('detected 1');
        expect(query('[data-test="measured-buildpack-use"]')?.textContent).toContain('ruby_buildpack');
        expect(query('[data-test="measured-buildpack-use"]')?.textContent).toContain('(other)');
        expect(text()).not.toContain('git.example.com');
        expect(query('[data-test="measured-buildpack-board"]')).toBeNull();
      });

      it('names the buildpacks, custom ones included, to a CF admin', async () => {
        endpoints.set([adminCfEndpoint]);
        measure.lifecycle.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        expect(query('[data-test="measured-buildpack-board"]')?.textContent).toContain('git.example.com');
      });

      it('puts the measurement in the anonymous and named exports', async () => {
        endpoints.set([adminCfEndpoint]);
        measure.lifecycle.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        const section = component.sections()[0];
        expect(component.exportPayload(section).composition.lifecycle_by_type).toEqual({ buildpack: 2, docker: 1, cnb: 0 });
        expect(component.detailPayload(section)?.app_lifecycle).toHaveLength(3);
      });

      describe('for a CF admin', () => {
        const deadList = (label: string) =>
          [...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-test="shape-dead-weight"] > *')]
            .find(el => el.textContent?.includes(label));

        beforeEach(async () => {
          endpoints.set([adminCfEndpoint]);
          await fixture.whenStable();
        });

        it('asks for both measurements before listing unused buildpacks', async () => {
          expect(deadList('Unused buildpacks')?.textContent).toContain('needs the app lifecycle');
          findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-lifecycle-dead"]').click();
          findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-ecosystem-dead"]').click();
          await fixture.whenStable();
          expect(measure.measureLifecycle).toHaveBeenCalledWith('cf-1');
          expect(measure.measureEcosystem).toHaveBeenCalledWith('cf-1');
        });

        it('lists defined buildpacks that no app was staged with', async () => {
          measure.lifecycle.set(new Map([['cf-1', measured]]));
          measure.ecosystem.set(new Map([['cf-1', ecosystem]]));
          await fixture.whenStable();
          const list = deadList('Unused buildpacks')?.textContent ?? '';
          expect(list).toContain('Unused buildpacks (1)');
          expect(list).toContain('go_buildpack');
          expect(list).not.toContain('ruby_buildpack');
        });

        it('needs the stack definitions to name the apps off the default stack', async () => {
          dataService('cf-1').apps.set([
            app('a1', { spaceGuid: 's1', orgGuid: 'o1', stackName: 'cflinuxfs4' }),
            app('a2', { spaceGuid: 's1', orgGuid: 'o1', stackName: 'cflinuxfs3' }),
          ]);
          await fixture.whenStable();
          expect(query('[data-test="shape-stack-stragglers"]')).toBeNull();
          findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-ecosystem-stacks"]').click();
          expect(measure.measureEcosystem).toHaveBeenCalledWith('cf-1');

          measure.ecosystem.set(new Map([['cf-1', ecosystem]]));
          await fixture.whenStable();
          const list = query('[data-test="shape-stack-stragglers"]')?.textContent ?? '';
          expect(list).toContain('app-a2');
          expect(list).toContain('on cflinuxfs3');
          expect(list).not.toContain('app-a1');
        });

        it('says so when the foundation flags no default stack', async () => {
          measure.ecosystem.set(new Map([['cf-1', { ...ecosystem, defaultStack: undefined }]]));
          await fixture.whenStable();
          expect(query('[data-test="stragglers-needs"]')?.textContent).toContain('No stack is flagged as the default');
        });
      });

      it('shows apps by stack as a share bar when more than one stack is pinned', async () => {
        dataService('cf-1').apps.set([
          app('a1', { spaceGuid: 's1', orgGuid: 'o1', stackName: 'cflinuxfs4' }),
          app('a2', { spaceGuid: 's1', orgGuid: 'o1', stackName: 'cflinuxfs3' }),
        ]);
        await fixture.whenStable();
        expect(text()).toContain('Apps by stack');
        expect(text()).toContain('cflinuxfs3 1 (50.0%)');
      });
    });

    describe('quotas', () => {
      const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
      const query = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
      const quota = (guid: string, name: string, totalMemoryInMB: number, organizationCount = 1) =>
        ({ guid, name, totalMemoryInMB, totalInstanceMemoryInMB: -1, totalInstances: -1, totalServiceInstances: -1, totalRoutes: -1, organizationCount }) as MeasuredQuotas['orgQuotas'][number];
      const measured: MeasuredQuotas = {
        orgQuotas: [quota('q-default', 'default', 10240, 0), quota('q-big', 'big', 1000)],
        spaceQuotas: [],
        fetchedAt: new Date(),
      };

      beforeEach(async () => {
        dataService('cf-1').orgs.set([{ ...org('o1'), quotaGuid: 'q-big' }, { ...org('o2'), quotaGuid: 'q-big' }]);
        await fixture.whenStable();
      });

      it('states the cost and starts the measurement for the section endpoint', async () => {
        expect(text()).toContain('2 requests, usage from the apps loaded');
        findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-quotas"]').click();
        await fixture.whenStable();
        expect(measure.measureQuotas).toHaveBeenCalledWith('cf-1');
      });

      it('shows utilisation and definition counts without naming an org', async () => {
        measure.quotas.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        const views = query('[data-test="measured-quotas"]')?.textContent ?? '';
        expect(views).toContain('Org memory utilisation');
        expect(views).toContain('1 of 2 org quotas in use');
        expect(views).toContain('started apps');
        expect(query('[data-test="measured-quota-table"]')).toBeNull();
        expect(text()).not.toContain('org-o2');
      });

      it('names the orgs by utilisation, with quota, used and limit, to a CF admin', async () => {
        endpoints.set([adminCfEndpoint]);
        measure.quotas.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        const table = query('[data-test="measured-quota-table"]');
        expect(table?.querySelector('tbody tr th')?.textContent).toContain('org-o1');
        const row = table?.querySelector('tbody tr')?.textContent ?? '';
        expect(row).toContain('big');
        expect(row).toContain('256');
        expect(row).toContain('1,000');
        expect(row).toContain('26%');
      });

      it('puts the tallies in the anonymous export and the named rows in the detail export', async () => {
        endpoints.set([adminCfEndpoint]);
        measure.quotas.set(new Map([['cf-1', measured]]));
        await fixture.whenStable();
        const section = component.sections()[0];
        expect(component.exportPayload(section).composition.quota_definitions?.org_quotas_defined).toBe(2);
        expect(component.exportPayload(section).composition.org_memory_utilisation_pct?.n).toBe(2);
        expect(component.detailPayload(section)?.quotas?.org_memory?.[0]).toMatchObject({ name: 'org-o1', used_mb: 256, limit_mb: 1000 });
      });

      describe('for a CF admin', () => {
        const deadList = (label: string) =>
          [...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-test="shape-dead-weight"] > *')]
            .find(el => el.textContent?.includes(label));

        beforeEach(async () => {
          endpoints.set([adminCfEndpoint]);
          await fixture.whenStable();
        });

        it('asks for the quotas before listing untouched ones', async () => {
          expect(deadList('Quotas assigned but untouched')?.textContent).toContain('needs the quotas');
          findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-quotas-dead"]').click();
          expect(measure.measureQuotas).toHaveBeenCalledWith('cf-1');
        });

        it('lists orgs on a non-default quota using no memory', async () => {
          measure.quotas.set(new Map([['cf-1', measured]]));
          await fixture.whenStable();
          const list = deadList('Quotas assigned but untouched')?.textContent ?? '';
          expect(list).toContain('Quotas assigned but untouched (1)');
          expect(list).toContain('org-o2');
          expect(list).not.toContain('org-o1');
          expect(list).toContain('service instances are not loaded');
        });
      });
    });

    describe('user kinds', () => {
      const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
      const query = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);

      it('is offered to a CF admin only', async () => {
        expect(query('[data-test="measure-user-kinds"]')).toBeNull();
        endpoints.set([adminCfEndpoint]);
        await fixture.whenStable();
        expect(text()).toContain('UAA is not read');
        findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-user-kinds"]').click();
        expect(measure.measureUserKinds).toHaveBeenCalledWith('cf-1');
      });

      it('names each kind with its count and where the answer came from', async () => {
        endpoints.set([adminCfEndpoint]);
        measure.userKinds.set(new Map([[
          'cf-1',
          { kinds: { individual: 5, client_credentials: 2, system: 1, unknown: 0 }, total: 8, fetchedAt: new Date() },
        ]]));
        await fixture.whenStable();
        const shown = query('[data-test="measured-user-kinds"]')?.textContent ?? '';
        expect(shown).toContain('individual 5');
        expect(shown).toContain('client credentials 2');
        expect(shown).toContain('from the CF API (UAA not read)');
        expect(component.detailPayload(component.sections()[0])?.user_kinds?.individual).toBe(5);
      });
    });

    it('shows the measured API version and latency, stating the sample count', async () => {
      measure.environment.set(new Map([
        ['cf-1', { cfApiVersion: '3.199.0', latency: { medianMs: 41.6, samples: 5 }, fetchedAt: new Date() }],
      ]));
      await fixture.whenStable();
      const strip = (fixture.nativeElement as HTMLElement).querySelector('[data-test="measured-environment"]');
      expect(strip?.textContent).toContain('3.199.0');
      expect(strip?.textContent).toContain('42 ms');
      expect(strip?.textContent).toContain('median of 5');
    });

    it('shows the measured bindings per app and per instance as distributions', async () => {
      measure.bindings.set(new Map([
        ['cf-1', { total: 3, perApp: [2, 1], perInstance: [3], fetchedAt: new Date() }],
      ]));
      await fixture.whenStable();
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Bindings per app');
      expect(text).toContain('Bindings per service instance');
    });

    it('renders measured ecosystem totals with their timestamp once available', async () => {
      measure.totals.set(new Map([
        ['cf-1', {
          counts: { buildpacks: 24, stacks: 2, isolation_segments: 1, domains: 4, organization_quotas: 11, space_quotas: 3, security_groups: null, users: 14 },
          fetchedAt: new Date(),
        }],
      ]));
      await fixture.whenStable();
      const strip = (fixture.nativeElement as HTMLElement).querySelector('[data-test="measured-totals"]');
      expect(strip?.textContent).toContain('24');
      expect(strip?.textContent).toContain('Org quotas');
      expect(strip?.textContent).toContain('unavailable');
    });

    it('hides export for non-admin endpoint connections', () => {
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-test="shape-export"]')).toBeNull();
    });

    it('shows export to a CF admin and builds a schema_version 1 payload', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-test="shape-export"]')).not.toBeNull();

      const payload = component.exportPayload(component.sections()[0]);
      expect(payload.schema_version).toBe(1);
      expect(payload.totals['organizations']).toBe(2);
      expect(payload.totals['spaces']).toBe(2);
      expect(payload.distributions.spaces_per_org).toMatchObject({ n: 2 });
    });

    it('shows compact bar stats from loaded data', () => {
      const bar = (fixture.nativeElement as HTMLElement).querySelector('[data-test="section-bar-stats"]');
      expect(bar?.textContent).toContain('1 apps');
      expect(bar?.textContent).toContain('100.0% started');
    });

    it('starts expanded with a single endpoint and collapses on bar toggle', async () => {
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('[data-test="shape-totals"]')).not.toBeNull();
      findButton(root, '[data-test="section-toggle"]').click();
      await fixture.whenStable();
      expect(root.querySelector('[data-test="shape-totals"]')).toBeNull();
      findButton(root, '[data-test="section-toggle"]').click();
      await fixture.whenStable();
      expect(root.querySelector('[data-test="shape-totals"]')).not.toBeNull();
    });

    it('says on the section button whether the section is open', async () => {
      const root = fixture.nativeElement as HTMLElement;
      const toggle = findButton(root, '[data-test="section-toggle"]');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      toggle.click();
      await fixture.whenStable();
      expect(findButton(root, '[data-test="section-toggle"]').getAttribute('aria-expanded')).toBe('false');
    });

    it('names each Compare checkbox by its endpoint', async () => {
      endpoints.set([cfEndpoint, { guid: 'cf-2', name: 'Second CF', cnsi_type: 'cf' } as EndpointModel]);
      await fixture.whenStable();
      const boxes = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('[data-test="compare-select"]');
      expect([...boxes].map(b => b.getAttribute('aria-label'))).toEqual([`Compare ${cfEndpoint.name}`, 'Compare Second CF']);
    });

    it('collapses by default with several endpoints; selecting two shows the compare strip', async () => {
      endpoints.set([cfEndpoint, { guid: 'cf-2', name: 'Second CF', cnsi_type: 'cf' } as EndpointModel]);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('[data-test="shape-totals"]')).toBeNull();
      expect(root.querySelector('[data-test="compare-now-strip"]')).toBeNull();

      const boxes = root.querySelectorAll<HTMLInputElement>('[data-test="compare-select"]');
      expect(boxes).toHaveLength(2);
      boxes[0].click();
      boxes[1].click();
      await fixture.whenStable();
      const strip = root.querySelector('[data-test="compare-now-strip"]');
      expect(strip?.textContent).toContain('2 sides selected');
      expect(root.querySelector('[data-test="compare-totals"]')).not.toBeNull();
      // each selected bar shows its side's identity color chip
      expect(root.querySelectorAll('[data-test="compare-select-dot"]')).toHaveLength(2);
    });

    it('starts a roles measurement, stating its single-request cost', async () => {
      expect((fixture.nativeElement as HTMLElement).textContent).toContain('1 request');
      findButton(fixture.nativeElement as HTMLElement, '[data-test="measure-roles"]').click();
      await fixture.whenStable();
      expect(measure.measureRoles).toHaveBeenCalledWith('cf-1');
    });

    it('renders defined stacks and buildpacks with unused stacks called out', async () => {
      measure.ecosystem.set(new Map([
        ['cf-1', {
          stacksDefined: ['cflinuxfs4', 'cflinuxfs3'],
          buildpacksDefined: ['ruby_buildpack', 'go_buildpack'],
          fetchedAt: new Date(),
        }],
      ]));
      await fixture.whenStable();
      const panel = (fixture.nativeElement as HTMLElement).querySelector('[data-test="measured-ecosystem"]');
      // Session apps pin only cflinuxfs4, so cflinuxfs3 is defined-but-unused.
      expect(panel?.textContent).toContain('cflinuxfs3');
      expect(panel?.textContent).toContain('unused');
      expect(panel?.textContent).toContain('ruby_buildpack');
    });
  });

  describe('detail (named) export', () => {
    const clickDetailExport = async (button = 'export-detail-json') => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      findButton(fixture.nativeElement as HTMLElement, `[data-test="${button}"]`).click();
      await fixture.whenStable();
    };

    beforeEach(() => {
      // jsdom has no download implementation; the click is all this asserts on.
      // Cleared per test — spying the same method twice reuses one mock, so
      // call history would otherwise carry over from the previous test.
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test').mockClear();
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined).mockClear();
      writeXlsxMock.mockClear();
    });

    it('stays hidden from a non-admin connection, alongside the anonymous export', () => {
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-test="shape-export-detail"]')).toBeNull();
    });

    it('names the endpoint, the orgs and the apps in the tree', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();

      const payload = component.detailPayload(component.sections()[0]);
      expect(payload?.mode).toBe('detail');
      expect(payload?.endpoint).toEqual({ guid: 'cf-1', name: 'My Cloud Foundry' });
      expect(payload?.organizations.map(o => o.name)).toEqual(['org-o1', 'org-o2']);
      expect(payload?.organizations[0].spaces?.map(s => s.name)).toEqual(['space-s1', 'space-s2']);
      expect(payload?.organizations[0].spaces?.[0].apps?.[0]).toMatchObject({ name: 'app-a1', memory_mb: 256 });
    });

    it('refuses to build a tree before the orgs drain has run', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      dataService('cf-1').orgsLastFetched.set(null);
      await fixture.whenStable();

      expect(component.canExportDetail(component.sections()[0])).toBe(false);
      expect(component.detailPayload(component.sections()[0])).toBeNull();
      const button = findButton(fixture.nativeElement as HTMLElement, '[data-test="export-detail-json"]');
      expect(button.disabled).toBe(true);
    });

    it('asks for confirmation naming what leaves the browser', async () => {
      await clickDetailExport();
      expect(confirmed.config?.title).toBe('Export named foundation data');
      expect(confirmed.config?.message).toContain('2 orgs');
      expect(confirmed.config?.message).toContain('My Cloud Foundry');
    });

    it('downloads nothing when the confirmation is declined', async () => {
      confirmed.accept = false;
      await clickDetailExport();
      expect(confirmed.config).not.toBeNull();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it('the spreadsheet form passes the same confirmation gate, then writes the flattened workbook', async () => {
      await clickDetailExport('export-detail-xlsx');
      expect(confirmed.config?.title).toBe('Export named foundation data');
      const sheets = writeXlsxMock.mock.calls[0][0];
      expect(sheets.map(s => s.sheet)).toEqual(['Overview', 'Organizations', 'Spaces', 'Apps']);
    });

    // The console's CSP refuses the blob: worker the writer starts for a
    // large sheet, and the download then fails without a word.
    it('writes both spreadsheets without a web worker', async () => {
      await clickDetailExport('export-detail-xlsx');
      component.downloadXlsx(component.sections()[0]);
      expect(writeXlsxMock.mock.calls.map(([, options]) => options)).toEqual([{ worker: false }, { worker: false }]);
    });

    it('declining the spreadsheet confirmation writes nothing', async () => {
      confirmed.accept = false;
      await clickDetailExport('export-detail-xlsx');
      expect(confirmed.config).not.toBeNull();
      expect(writeXlsxMock).not.toHaveBeenCalled();
    });

    it('mentions role grants in the confirmation only once they are measured', async () => {
      measure.roles.set(new Map([
        ['cf-1', {
          users: [user('alice', { orgRoles: [{ orgGuid: 'o1', roles: ['org_manager'] }] })],
          fetchedAt: new Date(),
        }],
      ]));
      await clickDetailExport();
      expect(confirmed.config?.message).toContain('user role grants');
      expect(component.detailPayload(component.sections()[0])?.organizations[0].roles).toEqual({
        alice: ['org_manager'],
      });
    });

    it('leaves service data out until the services drain has run', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      expect(component.detailPayload(component.sections()[0])?.organizations[0].spaces?.[0])
        .not.toHaveProperty('service_instances');

      dataService('cf-1').servicesDetailsLastFetched.set(new Date('2026-08-01T10:00:00Z'));
      await fixture.whenStable();
      const payload = component.detailPayload(component.sections()[0]);
      expect(payload?.organizations[0].spaces?.[0].service_instances?.[0].guid).toBe('si1');
      expect(payload?.organizations[0].spaces?.[0].apps?.[0].service_bindings?.[0].guid).toBe('b1');
      expect(payload?.drains['services']).toBe('2026-08-01T10:00:00.000Z');
      // 1 instance loaded against a session count of 3 — a prefix, and it says so.
      expect(payload?.truncated).toEqual(['service_instances']);
    });
  });

  describe('service composition', () => {
    const root = () => fixture.nativeElement as HTMLElement;
    const plan = { guid: 'p1', name: 'small', serviceOffering: { guid: 'o1', name: 'mysql' } };

    beforeEach(async () => {
      const svc = dataService('cf-1');
      svc.serviceInstances.set([
        serviceInstance('si1', 's1', { servicePlan: plan }),
        serviceInstance('si2', 's1', { servicePlan: plan }),
        serviceInstance('si3', 's1', { servicePlan: plan }),
      ]);
      svc.servicesDetailsLastFetched.set(new Date('2026-08-01T10:00:00Z'));
      await fixture.whenStable();
    });

    it('shows instances per offering and plan to everyone, without names', () => {
      const text = root().textContent ?? '';
      expect(text).toContain('Instances per offering');
      expect(text).toContain('Instances per plan');
      expect(root().querySelector('[data-test="shape-service-boards"]')).toBeNull();
    });

    it('names the consumed offerings and plans to a CF admin', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      const boards = root().querySelector('[data-test="shape-service-boards"]');
      expect(boards?.textContent).toContain('mysql');
      expect(boards?.textContent).toContain('mysql / small');
    });

    it('exports the distributions only while the instance list is complete', async () => {
      expect(component.exportPayload(component.sections()[0]).distributions.service_instances_per_plan)
        .toMatchObject({ n: 1, sum: 3 });
      dataService('cf-1').serviceInstancesCount.set(10);
      await fixture.whenStable();
      expect(component.exportPayload(component.sections()[0]).distributions)
        .not.toHaveProperty('service_instances_per_plan');
      expect(root().textContent).not.toContain('Instances per offering');
    });
  });

  describe('leaderboards', () => {
    const root = () => fixture.nativeElement as HTMLElement;
    const lists = () => [...root().querySelectorAll('[data-test="shape-leaderboards"] table')];

    it('shows no named lists to a user who is not a CF admin', async () => {
      expect(root().querySelector('[data-test="shape-leaderboards"]')).toBeNull();
      expect(root().querySelector('[data-test="show-top"]')).toBeNull();
    });

    it('shows the five ranked lists, linked, to a CF admin', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      expect(lists()).toHaveLength(5);
      const first = lists()[0].querySelector('a');
      expect(first?.textContent?.trim()).toBe('org-o1');
      expect(first?.getAttribute('href')).toBe('/cloud-foundry/cf-1/organizations/o1');
    });

    it('defaults the depth to ten and offers 10, 25, 50 and All', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      const select = root().querySelector<HTMLSelectElement>('[data-test="show-top"]');
      expect(select?.value).toBe('10');
      expect([...(select?.options ?? [])].map(o => o.textContent?.trim())).toEqual(['10', '25', '50', 'All']);
    });

    it('caps each list at the chosen depth and says how many it hides', async () => {
      endpoints.set([adminCfEndpoint]);
      const svc = dataService('cf-1');
      svc.apps.set(Array.from({ length: 12 }, (_, i) =>
        app(`a${i}`, { spaceGuid: 's1', orgGuid: 'o1', memory: 100 + i, instances: 1 })));
      await fixture.whenStable();
      const appRows = () => lists()[4].querySelectorAll('tbody tr').length;
      expect(appRows()).toBe(10);
      expect(root().textContent).toContain('showing 10 of 12');

      const select = root().querySelector<HTMLSelectElement>('[data-test="show-top"]');
      if (!select) {
        throw new Error('no depth control');
      }
      select.value = 'all';
      select.dispatchEvent(new Event('change'));
      await fixture.whenStable();
      expect(appRows()).toBe(12);
    });

    it('names the holder on each concentration tile and links to it, for a CF admin', async () => {
      endpoints.set([adminCfEndpoint]);
      await fixture.whenStable();
      const holders = [...root().querySelectorAll<HTMLAnchorElement>('[data-test="shape-concentration"] a')];
      expect(holders.map(a => a.textContent?.trim())).toEqual(['space-s1', 'org-o1', 'org-o1']);
      expect(holders[0].getAttribute('href')).toBe('/cloud-foundry/cf-1/organizations/o1/spaces/s1/summary');
    });

    it('leaves the tiles as plain text for a user who is not a CF admin', () => {
      expect(root().querySelector('[data-test="shape-concentration"] a')).toBeNull();
      expect(component.concentrationTiles(component.sections()[0]).every(tile => !tile.holder)).toBe(true);
    });

    describe('dead weight', () => {
      const deadList = (label: string) =>
        [...root().querySelectorAll('[data-test="shape-dead-weight"] > *')].find(el => el.textContent?.includes(label));

      beforeEach(async () => {
        endpoints.set([adminCfEndpoint]);
        await fixture.whenStable();
      });

      it('shows count headings, and None for an empty list', () => {
        // fixture: o2 has no spaces; o2 has no apps; a1 has no routes
        expect(deadList('Orgs with no spaces')?.textContent).toContain('Orgs with no spaces (1)');
        expect(deadList('Orgs with no spaces')?.textContent).toContain('org-o2');
        expect(deadList('Apps with no routes')?.textContent).toContain('(1)');
      });

      it('says None once nothing is left', async () => {
        dataService('cf-1').apps.set([app('a9', { spaceGuid: 's1', orgGuid: 'o1', routes: [{ guid: 'r', url: 'x' }] })]);
        await fixture.whenStable();
        expect(deadList('Apps with no routes')?.textContent).toContain('None');
      });

      it('offers the roles measurement, with its cost, until users are measured', () => {
        const row = deadList('Orgs with no users');
        expect(row?.textContent).toContain('1 request');
        findButton(row as HTMLElement, '[data-test="measure-roles-dead"]').click();
        expect(measure.measureRoles).toHaveBeenCalledWith('cf-1');
      });

      it('lists orgs with no users once roles are measured', async () => {
        measure.roles.set(new Map([['cf-1', {
          fetchedAt: new Date(),
          users: [user('alice', { orgRoles: [{ orgGuid: 'o1', roles: ['manager'] }] })],
        } as MeasuredRoles]]));
        await fixture.whenStable();
        expect(deadList('Orgs with no users')?.textContent).toContain('org-o2');
        expect(deadList('Orgs with no users')?.textContent).not.toContain('org-o1');
      });

      it('needs the services load to name spaces with services but no apps', async () => {
        expect(deadList('Spaces with service instances')?.textContent).toContain('not loaded');
        const svc = dataService('cf-1');
        svc.apps.set([]);
        svc.servicesDetailsLastFetched.set(new Date('2026-08-01T10:00:00Z'));
        await fixture.whenStable();
        expect(deadList('Spaces with service instances')?.textContent).toContain('space-s1');
        expect(deadList('Spaces with service instances')?.textContent).toContain('1 service instance, no apps');
        // 1 instance loaded against a session count of 3: the list says it may be missing spaces.
        expect(deadList('Spaces with service instances')?.textContent).toContain('may be missing spaces');

        svc.serviceInstancesCount.set(1);
        await fixture.whenStable();
        expect(deadList('Spaces with service instances')?.textContent).not.toContain('may be missing spaces');
      });

      it('caps each list at the page depth', async () => {
        dataService('cf-1').apps.set(Array.from({ length: 12 }, (_, i) =>
          app(`n${i}`, { spaceGuid: 's1', orgGuid: 'o1' })));
        await fixture.whenStable();
        expect(deadList('Apps with no routes')?.querySelectorAll('tbody tr')).toHaveLength(10);
      });
    });
  });
});
