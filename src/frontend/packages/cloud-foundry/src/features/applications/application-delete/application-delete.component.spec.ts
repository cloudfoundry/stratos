import { DatePipe } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { importProvidersFrom, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { TabNavService } from '@stratosui/core';
import { STORE_TEST_PROVIDERS } from '@stratosui/store/testing';
import {
  generateTestApplicationServiceProvider,
  ApplicationStateService,
  ApplicationEnvVarsHelper,
  generateCfBaseTestModulesNoShared,
} from '@test-framework/cf';

import { ApplicationDeleteComponent } from './application-delete.component';
import { AppDeleteSelectionService } from '../app-delete-selection.service';
import { AppDetailDataService } from '../app-detail-data.service';
import { CfAppsSignalConfigService } from '../../../shared/signal-list-configs/app/cf-apps-signal-config.service';

function makeStubAppDetailDataService() {
  const _errors = signal<Record<string, unknown | null>>({
    app: null, summary: null, stats: null, envVars: null,
    space: null, org: null, domains: null, routes: null, serviceBindings: null,
  });
  const _loading = signal<Record<string, boolean>>({
    app: false, summary: false, stats: false, envVars: false,
    space: false, org: false, domains: false, routes: false, serviceBindings: false,
  });
  return {
    errors: _errors.asReadonly(),
    loading: _loading.asReadonly(),
    app: signal(undefined).asReadonly(),
    summary: signal(undefined).asReadonly(),
    stats: signal([]).asReadonly(),
    envVars: signal(undefined).asReadonly(),
    space: signal(undefined).asReadonly(),
    org: signal(undefined).asReadonly(),
    domains: signal([]).asReadonly(),
    routes: signal(null).asReadonly(),
    serviceBindings: signal(null).asReadonly(),
    refresh: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
  };
}

function makeStubSignalConfigService() {
  const pageIndex = signal(0);
  const pageSize = signal(20);
  const filterSig = signal(() => true);
  const sortSig = signal({ field: 'name' as const, direction: 'asc' as const });
  const view = {
    pagedItems: signal([]).asReadonly(),
    totalFilteredResults: signal(0).asReadonly(),
    totalPages: signal(1).asReadonly(),
  };
  const orchestrator = {
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
  };
  return {
    initialize: vi.fn(),
    loadAll: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn().mockResolvedValue(undefined),
    deleteApp: vi.fn().mockResolvedValue(undefined),
    deleteRoute: vi.fn().mockResolvedValue(undefined),
    deleteServiceBinding: vi.fn().mockResolvedValue(undefined),
    fetchAppRoutes: vi.fn().mockResolvedValue([]),
    fetchAppServiceBindings: vi.fn().mockResolvedValue([]),
    filter: filterSig,
    sort: sortSig,
    pageSize,
    pageIndex,
    view,
    orchestrator,
  };
}

describe('ApplicationDeleteComponent', () => {
  let component: ApplicationDeleteComponent;
  let fixture: ComponentFixture<ApplicationDeleteComponent>;
  let stubSignalConfig: ReturnType<typeof makeStubSignalConfigService>;
  let selection: AppDeleteSelectionService;
  const appId = '1';
  const cfId = '2';

  beforeEach(async () => {
    stubSignalConfig = makeStubSignalConfigService();
    await TestBed.configureTestingModule({
      imports: [
        ApplicationDeleteComponent,
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...STORE_TEST_PROVIDERS,
        importProvidersFrom(generateCfBaseTestModulesNoShared()),
        generateTestApplicationServiceProvider(appId, cfId),
        ApplicationStateService,
        ApplicationEnvVarsHelper,
        TabNavService,
        DatePipe,
        { provide: CfAppsSignalConfigService, useValue: stubSignalConfig },
        { provide: AppDetailDataService, useValue: makeStubAppDetailDataService() },
        AppDeleteSelectionService,
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ApplicationDeleteComponent);
    component = fixture.componentInstance;
    selection = TestBed.inject(AppDeleteSelectionService);
    // Replace the real router's navigate with a stub so the confirm-step
    // submit doesn't blow up on the empty router config we provided. The
    // tests exercise the selection-stash side effect, not navigation.
    const router = TestBed.inject(Router);
    (router as any).navigate = vi.fn().mockResolvedValue(true);
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('opening step', () => {
    const text = (f: ComponentFixture<ApplicationDeleteComponent>) => (f.nativeElement as HTMLElement).textContent ?? '';
    const activeStepTitle = (f: ComponentFixture<ApplicationDeleteComponent>) =>
      (f.nativeElement as HTMLElement).querySelector('.steppers-header--active')?.textContent?.trim();

    it('opens on Routes when the routes arrive after the page has rendered', async () => {
      let routesArrive!: (routes: unknown[]) => void;
      const routes = new Promise<unknown[]>(resolve => { routesArrive = resolve; });
      stubSignalConfig.fetchAppRoutes.mockReturnValue(routes);
      const slow = TestBed.createComponent(ApplicationDeleteComponent);
      await slow.whenStable();
      expect(text(slow)).not.toContain('Please confirm');

      routesArrive([{ guid: 'r1', url: 'app.example.com' }]);
      await routes;
      await slow.whenStable();
      expect(activeStepTitle(slow)).toContain('Routes');
      expect(text(slow)).toContain('Please select any attached application routes');
      expect(text(slow)).not.toContain('Please confirm');
    });

    it('opens on Confirm when the application has no routes or bindings', async () => {
      await fixture.whenStable();
      expect(text(fixture)).toContain('Please confirm');
    });
  });

  // A failed request must not look like "none": the routes would be left
  // behind without a word (#6318).
  describe('when the routes or bindings cannot be loaded', () => {
    type Wizard = ComponentFixture<ApplicationDeleteComponent>;
    const el = (f: Wizard) => f.nativeElement as HTMLElement;
    const find = (f: Wizard, name: string) => el(f).querySelector<HTMLElement>(`[data-test="${name}"]`);
    const activeStep = (f: Wizard) => el(f).querySelector('.steppers-header--active')?.textContent;
    const opened = async () => {
      const f = TestBed.createComponent(ApplicationDeleteComponent);
      await f.whenStable();
      return f;
    };

    it('opens on Routes, says so, and loads them on Retry', async () => {
      stubSignalConfig.fetchAppRoutes.mockRejectedValueOnce(new Error('boom'));
      const f = await opened();
      expect(activeStep(f)).toContain('Routes');
      expect(find(f, 'routes-failed')?.textContent).toContain('could not be loaded');

      stubSignalConfig.fetchAppRoutes.mockResolvedValueOnce([{ guid: 'r1', url: 'app.example.com' }]);
      find(f, 'routes-retry')!.click();
      await f.whenStable();
      expect(find(f, 'routes-failed')).toBeNull();
      expect(el(f).textContent).toContain('app.example.com');
      expect(activeStep(f)).toContain('Routes');
      expect(f.componentInstance.leftBehind()).toBe('');
    });

    it('still says so when Retry fails too', async () => {
      stubSignalConfig.fetchAppRoutes.mockRejectedValue(new Error('boom'));
      const f = await opened();
      find(f, 'routes-retry')!.click();
      await f.whenStable();
      expect(stubSignalConfig.fetchAppRoutes).toHaveBeenCalledTimes(3); // the first wizard, this one, Retry
      expect(find(f, 'routes-failed')).not.toBeNull();
      expect(find(f, 'routes-retry')?.hasAttribute('disabled')).toBe(false);
    });

    it('stays on Routes when Retry finds none', async () => {
      stubSignalConfig.fetchAppRoutes.mockRejectedValueOnce(new Error('boom'));
      const f = await opened();
      find(f, 'routes-retry')!.click();
      await f.whenStable();
      expect(activeStep(f)).toContain('Routes');
      expect(el(f).textContent).toContain('This application has no routes.');
    });

    it('says so for the bindings', async () => {
      stubSignalConfig.fetchAppServiceBindings.mockRejectedValueOnce(new Error('boom'));
      const f = await opened();
      expect(activeStep(f)).toContain('Service Instances');
      expect(find(f, 'bindings-failed')?.textContent).toContain('could not be loaded');
    });

    it('knows what would be left behind, for the Confirm step', async () => {
      expect(fixture.componentInstance.leftBehind()).toBe('');
      stubSignalConfig.fetchAppRoutes.mockRejectedValue(new Error('boom'));
      expect((await opened()).componentInstance.leftBehind()).toBe('routes');
      stubSignalConfig.fetchAppServiceBindings.mockRejectedValue(new Error('boom'));
      expect((await opened()).componentInstance.leftBehind()).toBe('routes and service bindings');
    });
  });

  it('confirm step submit stashes selections in AppDeleteSelectionService', async () => {
    component.selectedRoutes = [{ guid: 'r-1' } as any, { guid: 'r-2' } as any];
    component.selectedServiceBindings = [{ guid: 'b-1' } as any];
    await component.confirmStepHandle.submit?.();
    expect(selection.requested()).toBe(true);
    expect(selection.routes()).toEqual([{ guid: 'r-1' }, { guid: 'r-2' }]);
    expect(selection.bindings()).toEqual([{ guid: 'b-1' }]);
  });

  it('confirm step submit stashes empty arrays when nothing was selected', async () => {
    component.selectedRoutes = [];
    component.selectedServiceBindings = [];
    await component.confirmStepHandle.submit?.();
    expect(selection.requested()).toBe(true);
    expect(selection.routes()).toEqual([]);
    expect(selection.bindings()).toEqual([]);
  });

  it('confirm step submit does NOT call deleteApp directly (the app page does)', async () => {
    component.selectedRoutes = [];
    component.selectedServiceBindings = [];
    await component.confirmStepHandle.submit?.();
    expect(stubSignalConfig.deleteApp).not.toHaveBeenCalled();
    expect(stubSignalConfig.deleteRoute).not.toHaveBeenCalled();
    expect(stubSignalConfig.deleteServiceBinding).not.toHaveBeenCalled();
  });
});
