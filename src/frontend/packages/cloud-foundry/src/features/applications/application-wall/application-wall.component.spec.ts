import { ComponentFixture, TestBed } from '@angular/core/testing';
import { importProvidersFrom, provideZonelessChangeDetection, Signal, signal, WritableSignal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { appLabelsFilterText } from '../../../shared/signal-list-configs/app/app-labels';

import { CurrentUserPermissionsService, TabNavService, TailwindSnackBarService } from '@stratosui/core';
import { STORE_TEST_PROVIDERS } from '@stratosui/store/testing';
import { CF_FAILURE_DETAIL, cfRequestFailure, snackText } from '@test-framework/cf';
import { generateCfBaseTestModulesNoShared } from '@test-framework/cloud-foundry-endpoint-service.helper';

import { ApplicationWallComponent } from './application-wall.component';
import { countDuplicateUrlEndpoints } from '@stratosui/store';
import { CfAppsSignalConfigService } from '../../../shared/signal-list-configs/app/cf-apps-signal-config.service';
import { CloudFoundryService } from '../../../shared/data-services/cloud-foundry.service';
import { CfCurrentUserPermissions } from '../../../user-permissions/cf-user-permissions-checkers';

function makeStubSignalConfigService() {
  const pageIndex = signal(0);
  const pageSize = signal(20);
  const filterSig = signal(() => true);
  const sortSig = signal({ field: 'name' as const, direction: 'asc' as const });
  const view = {
    pagedItems: signal([]).asReadonly(),
    totalItems: signal(0).asReadonly(),
    totalFilteredResults: signal(0).asReadonly(),
    totalPages: signal(1).asReadonly(),
  };
  const orchestrator = {
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
  };
  const allOption = { label: 'All', value: null };
  return {
    initialize: vi.fn(),
    initializeForSpace: vi.fn(),
    clearLockedSpace: vi.fn(),
    loadAll: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
    deleteApp: vi.fn().mockResolvedValue(undefined),
    startApp: vi.fn().mockResolvedValue(undefined),
    stopApp: vi.fn().mockResolvedValue(undefined),
    restartApp: vi.fn().mockResolvedValue(undefined),
    restageApp: vi.fn().mockResolvedValue(undefined),
    clearFilters: vi.fn(),
    startStatsPolling: vi.fn(),
    registerSortExtractor: vi.fn(),
    registerFilterExtractor: vi.fn(),
    filter: filterSig,
    sort: sortSig,
    pageSize,
    pageIndex,
    view,
    orchestrator,
    selectedCnsi: signal<string | null>(null),
    selectedOrg: signal<string | null>(null),
    selectedSpace: signal<string | null>(null),
    selectedStacks: signal<string[] | null>(null),
    selectedStates: signal<string[] | null>(null),
    lastRefreshedRange: signal<any>(null),
    nameFilter: signal(''),
    filterField: signal('name'),
    viewMode: signal<'table' | 'card'>('table'),
    cnsiOptions: signal([allOption]).asReadonly(),
    orgOptions: signal([allOption]).asReadonly(),
    orgSpaceByName: signal(false).asReadonly(),
    orgSpaceByNameAvailable: signal(false).asReadonly(),
    setOrgSpaceByName: vi.fn(),
    spaceOptions: signal([allOption]).asReadonly(),
    stackUiVisible: signal(false).asReadonly(),
    stackOptions: signal([allOption]).asReadonly(),
    statusOptions: signal(['Deployed - Online', 'Stopped', 'Crashed', 'Failed']).asReadonly(),
    endpointNames: signal(new Map<string, string>()).asReadonly(),
    orgNames: signal(new Map<string, string>()).asReadonly(),
    spaceNames: signal(new Map<string, string>()).asReadonly(),
    appStats: signal(new Map<string, unknown>()).asReadonly(),
  };
}

describe('ApplicationWallComponent', () => {
  let component: ApplicationWallComponent;
  let fixture: ComponentFixture<ApplicationWallComponent>;
  let stubSignalConfig: ReturnType<typeof makeStubSignalConfigService>;
  // Source for the wall's own create-application permission check, so a
  // spec can emit on it after the wall is gone.
  let canCreate: WritableSignal<boolean>;

  beforeEach(async () => {
    stubSignalConfig = makeStubSignalConfigService();
    // Stub CloudFoundryService with fixed endpoint signals; the real one
    // reads EndpointsDataService, which holds no endpoints in isolation.
    const endpoints: any[] = [
      {
        guid: 'cnsi-1',
        name: 'CF 1',
        cnsi_type: 'cf',
        connectionStatus: 'connected',
        api_endpoint: { Scheme: 'https', Host: 'cf-1.example.com', Path: '' },
      },
    ];
    const stubCloudFoundryService = {
      cfEndpoints: signal(endpoints),
      connectedCFEndpoints: signal(endpoints),
      hasConnectedCFEndpoints: signal(true),
      hasRegisteredCFEndpoints: signal(true),
    };
    await TestBed.configureTestingModule({
      imports: [
        ApplicationWallComponent,
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...STORE_TEST_PROVIDERS,
        importProvidersFrom(generateCfBaseTestModulesNoShared()),
        TabNavService,
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: {},
              queryParams: {}
            }
          }
        },
        { provide: CfAppsSignalConfigService, useValue: stubSignalConfig },
        { provide: CloudFoundryService, useValue: stubCloudFoundryService },
      ]
    }).compileComponents();

    canCreate = signal(false);
    const perms = TestBed.inject(CurrentUserPermissionsService);
    const realCan = perms.can.bind(perms);
    vi.spyOn(perms, 'can').mockImplementation(((action: unknown, ...rest: unknown[]) =>
      action === CfCurrentUserPermissions.APPLICATION_CREATE
        ? canCreate
        : (realCan as (...a: unknown[]) => Signal<boolean>)(action, ...rest)) as typeof perms.can);

    fixture = TestBed.createComponent(ApplicationWallComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  it('initializes the signal config service with connected CF guids on ngOnInit', async () => {
    // fixture.detectChanges() in beforeEach already ran ngOnInit once via
    // the Angular lifecycle. Reset the mock so the explicit call below is
    // what the assertions observe.
    stubSignalConfig.initialize.mockClear();
    await component.ngOnInit();
    expect(stubSignalConfig.initialize).toHaveBeenCalledTimes(1);
    // We just want to confirm the wiring fires and passes an array of guids.
    expect(Array.isArray(stubSignalConfig.initialize.mock.calls[0][0])).toBe(true);
  });

  it('builds a SignalListConfig after ngOnInit', async () => {
    await component.ngOnInit();
    const cfg = component.listConfig();
    expect(cfg).toBeDefined();
    expect(cfg!.columns.length).toBeGreaterThan(0);
    expect(cfg!.getRowKey({
      cnsiGuid: 'cnsi-1',
      guid: 'app-1',
      name: 'test',
      state: 'STARTED',
      spaceGuid: 'sp',
      instances: 1,
      createdAt: '',
      updatedAt: '',
    } as any)).toBe('cnsi-1:app-1');
  });

  it('wires filterDropdowns and nameFilter into listConfig', async () => {
    await component.ngOnInit();
    const cfg = component.listConfig();
    expect(cfg).toBeDefined();
    expect(cfg!.nameFilter).toBe(stubSignalConfig.nameFilter);
    expect(cfg!.filterDropdowns).toBeDefined();
    expect(cfg!.filterDropdowns!.map(d => d.label)).toEqual(['Cloud Foundry', 'Organization', 'Space']);
    expect(cfg!.filterDropdowns![0].selected).toBe(stubSignalConfig.selectedCnsi);
    expect(cfg!.filterDropdowns![1].selected).toBe(stubSignalConfig.selectedOrg);
    expect(cfg!.filterDropdowns![2].selected).toBe(stubSignalConfig.selectedSpace);
  });

  it('lines up the columns with counts and amounts', async () => {
    await component.ngOnInit();
    expect(component.listConfig()!.columns.filter(c => c.align === 'numeric').map(c => c.key)).toEqual(['instances', 'memory', 'diskQuota']);
  });

  it('adds a Last Refreshed column directly after Created', async () => {
    await component.ngOnInit();
    const cfg = component.listConfig();
    expect(cfg).toBeDefined();
    const headers = cfg!.columns.map(c => c.header);
    const createdIdx = headers.indexOf('Created');
    expect(createdIdx).toBeGreaterThanOrEqual(0);
    expect(headers[createdIdx + 1]).toBe('Last Refreshed');

    const lastRefreshedCol = cfg!.columns.find(c => c.header === 'Last Refreshed');
    expect(lastRefreshedCol).toBeDefined();
    expect(lastRefreshedCol!.key).toBe('lastRefreshedAt');
    expect(lastRefreshedCol!.sortField).toBe('lastRefreshedAt');
    expect(lastRefreshedCol!.render({ lastRefreshedAt: '2026-07-15T12:00:00Z' } as any))
      .toBe(ApplicationWallComponent.formatDate('2026-07-15T12:00:00Z'));
    expect(lastRefreshedCol!.render({} as any)).toBe('—');
  });

  it('includes lastRefreshedAt in filterColumns and wires filterRanges to appsConfig.lastRefreshedRange', async () => {
    await component.ngOnInit();
    const cfg = component.listConfig();
    expect(cfg).toBeDefined();
    expect(cfg!.filterColumns).toContain('lastRefreshedAt');
    expect(cfg!.filterRanges).toBeDefined();
    const range = cfg!.filterRanges!.find(r => r.field === 'lastRefreshedAt');
    expect(range).toBeDefined();
    expect(range!.valueType).toBe('date');
    expect(range!.selected).toBe(stubSignalConfig.lastRefreshedRange);
  });

  it('exposes and renders application labels', async () => {
    await component.ngOnInit();
    const cfg = component.listConfig()!;
    expect(cfg.filterColumns).toContain('labels');
    expect(stubSignalConfig.registerFilterExtractor).toHaveBeenCalledWith('labels', appLabelsFilterText);
    const column = cfg.columns.find(c => c.key === 'labels')!;
    expect(column.render({ labels: { team: 'platform', empty: '' } } as any)).toBe('team=platform, empty=');
    expect(column.render({} as any)).toBe('—');
  });

  it('shows Create Application while the create permission holds', () => {
    expect(component.createApplicationAction.visible!()).toBe(false);
    canCreate.set(true);
    expect(component.createApplicationAction.visible!()).toBe(true);
    canCreate.set(false);
    expect(component.createApplicationAction.visible!()).toBe(false);
  });

  it('says why a row action failed in Cloud Foundry\'s words', async () => {
    const snackError = vi.spyOn(TestBed.inject(TailwindSnackBarService), 'error').mockImplementation(() => undefined as never);
    stubSignalConfig.stopApp.mockRejectedValueOnce(cfRequestFailure());
    await component.ngOnInit();
    const row: any = { cnsiGuid: 'cnsi-1', guid: 'app-1', name: 'test', state: 'STARTED', spaceGuid: 'sp', instances: 1 };
    component.listConfig()!.columns.find(c => c.kind === 'actions')!.actions!(row).find(a => a.label === 'Stop')!.invoke(row);
    await vi.waitFor(() => expect(snackError).toHaveBeenCalled());

    expect(snackText(snackError.mock.calls[0][0])).toBe(`Stop failed: ${CF_FAILURE_DETAIL}`);
  });

  it('scopes stats polling to the wall: passes its own DestroyRef', async () => {
    stubSignalConfig.startStatsPolling.mockClear();
    await component.ngOnInit();
    const host = stubSignalConfig.startStatsPolling.mock.calls[0]?.[0] as { destroyed: boolean } | undefined;
    expect(host?.destroyed).toBe(false);

    fixture.destroy();
    expect(host?.destroyed).toBe(true);
  });
});

describe('countDuplicateUrlEndpoints (shared dup-URL helper)', () => {
  const ep = (guid: string, host: string) => ({
    guid,
    name: guid,
    api_endpoint: { Scheme: 'https', Host: host, Path: '' },
  } as any);

  it('returns null for zero or one endpoint', () => {
    expect(countDuplicateUrlEndpoints([])).toBeNull();
    expect(countDuplicateUrlEndpoints([ep('a', 'cf.a')])).toBeNull();
  });

  it('returns null when all URLs are distinct', () => {
    expect(countDuplicateUrlEndpoints([
      ep('a', 'cf-a.example.com'),
      ep('b', 'cf-b.example.com'),
    ])).toBeNull();
  });

  it('returns endpoint count in duplicate groups when URLs collide', () => {
    expect(countDuplicateUrlEndpoints([
      ep('a', 'cf.example.com'),
      ep('b', 'cf.example.com'),
    ])).toBe(2);
  });

  it('counts only endpoints in duplicate groups, not distinct-URL endpoints', () => {
    expect(countDuplicateUrlEndpoints([
      ep('a', 'cf.example.com'),
      ep('b', 'cf.example.com'),
      ep('c', 'cf-other.example.com'),
    ])).toBe(2);
  });

  it('sums across multiple duplicate groups', () => {
    expect(countDuplicateUrlEndpoints([
      ep('a', 'cf.example.com'),
      ep('b', 'cf.example.com'),
      ep('c', 'cf-two.example.com'),
      ep('d', 'cf-two.example.com'),
      ep('e', 'cf-two.example.com'),
    ])).toBe(5);
  });
});
