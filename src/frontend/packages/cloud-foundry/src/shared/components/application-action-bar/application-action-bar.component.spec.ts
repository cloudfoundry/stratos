import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, computed, inject, provideZonelessChangeDetection, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { CdkPortalOutlet } from '@angular/cdk/portal';
import { describe, it, expect, vi } from 'vitest';

import {
  ApplicationServiceMock,
  makeAppDetailDataServiceStub,
  generateCfStoreModules,
  ApplicationStateService,
  ApplicationEnvVarsHelper,
} from '@test-framework/cf';
import { ApplicationService } from '@stratosui/cloud-foundry';
import { AppDetailDataService } from '../../../features/applications/app-detail-data.service';
import { CurrentUserPermissionsService, TabNavService } from '@stratosui/core';

import { AppApplicationActionsService } from '../../services/application-actions.service';
import { AppLifecycleProgressService } from '../app-lifecycle-progress/app-lifecycle-progress.service';
import { AppApplicationActionBarComponent } from './application-action-bar.component';

/**
 * Host component for the action-bar tests.
 *
 * AppApplicationActionBarComponent renders its content through a
 * <app-page-sub-nav> which uses a CDK TemplatePortal published via
 * TabNavService.setSubNav(). In production a portal outlet in dashboard-base
 * mounts that portal so the buttons appear in the page header. In tests we
 * mount our own CdkPortalOutlet bound to TabNavService.tabSubNav so the
 * projected template renders into the fixture DOM and we can assert on it.
 */
@Component({
  selector: 'app-action-bar-test-host',
  standalone: true,
  imports: [CommonModule, CdkPortalOutlet, AppApplicationActionBarComponent],
  template: `
    <app-application-action-bar></app-application-action-bar>
    <div data-test-id="portal-outlet">
      @if (portal(); as portal) {
        <ng-container [cdkPortalOutlet]="portal"></ng-container>
      }
    </div>
  `,
})
class ActionBarTestHostComponent {
  portal = inject(TabNavService).tabSubNav;
}

describe('AppApplicationActionBarComponent', () => {
  let fixture: ComponentFixture<ActionBarTestHostComponent>;
  let applicationServiceMock: ApplicationServiceMock;

  /**
   * Build the test bed with optional overrides applied to the detail
   * service stub so each test can shape the app state, URL and running
   * flag independently.
   */
  async function setUp(
    overrides: {
      state?: any;
      url?: string | null;
      running?: boolean;
      inFlight?: boolean;
    } = {}
  ) {
    applicationServiceMock = new ApplicationServiceMock();
    // Bypass waitForCFPermissions in the *appCfUserPermission directive: when
    // endpointGuid is empty the directive resolves to observableOf(true) and
    // we don't need to seed CF role state into the test store.
    (applicationServiceMock as any).cfGuid = '';

    const appState = signal(overrides.state ?? { label: '', indicator: null, actions: null });
    const detailStub = {
      ...makeAppDetailDataServiceStub(),
      // The permission-gated block needs the space.
      space: signal({ guid: 'mockSpaceGuid', name: 'mockSpace' } as any).asReadonly(),
      state: appState.asReadonly(),
      url: computed(() => overrides.url ?? null),
      running: computed(() => overrides.running ?? false),
    };

    // Mock action methods so click handlers don't trigger real navigation/dispatch.
    // The component reads `actions.inFlight` as a readonly Signal and pipes it
    // through toObservable() — the mock must expose a real Signal here, not
    // just a value, or toObservable will throw "source is not a function".
    const actionsMock = {
      inFlight: signal(overrides.inFlight ?? false).asReadonly(),
      restart: vi.fn(),
      stop: vi.fn(),
      start: vi.fn(),
      restage: vi.fn(),
      redirectToDelete: () => {},
    };

    // Force *appCfUserPermission to render its template by saying "yes" to all
    // permission checks. The directive renders while can() reads true.
    const permissionsMock = {
      can: vi.fn().mockReturnValue(signal(true)),
    };

    await TestBed.configureTestingModule({
      imports: [
        ActionBarTestHostComponent,
        ...generateCfStoreModules(),
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ApplicationService, useValue: applicationServiceMock },
        { provide: AppDetailDataService, useValue: detailStub },
        { provide: AppApplicationActionsService, useValue: actionsMock },
        { provide: AppLifecycleProgressService, useValue: { setAnchor: vi.fn() } },
        { provide: CurrentUserPermissionsService, useValue: permissionsMock },
        ApplicationStateService,
        ApplicationEnvVarsHelper,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ActionBarTestHostComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { appState, actionsMock };
  }

  // #6126: every application tab offers the CF CLI menu beside the actions.
  it('offers the CF CLI menu, with CF CLI All leading to the application\'s CLI page', async () => {
    await setUp({
      state: {
        label: 'Running', indicator: null, actions: { restart: true, stop: true, start: false, restage: true },
      },
    });

    const root: HTMLElement = fixture.nativeElement;
    const trigger = root.querySelector('button[aria-label="CF CLI"]') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    trigger.click();
    await fixture.whenStable();
    const all = root.querySelector('a[role="menuitem"]') as HTMLAnchorElement;
    expect(all?.textContent).toContain('CF CLI All');
    // setUp blanks the mock's cfGuid for the permission directive, so only the tail is fixed.
    expect(all.getAttribute('href')).toMatch(/^\/applications\/.*\/mockAppGuid\/cli$/);
  });

  it('renders restart/stop/restage buttons when app is started', async () => {
    await setUp({
      state: {
        label: 'Running',
        indicator: null,
        actions: { restart: true, stop: true, start: false, restage: true },
      },
    });

    const root: HTMLElement = fixture.nativeElement;
    const restartBtn = root.querySelector('button[name="restart"]');
    const stopBtn = root.querySelector('button[name="stop"]');
    const restageBtn = root.querySelector('button[name="restage"]');
    const startBtn = root.querySelector('button[name="start"]');

    expect(restartBtn).toBeTruthy();
    expect(stopBtn).toBeTruthy();
    expect(restageBtn).toBeTruthy();
    // Stop is shown via @if/@else, so start must not appear
    expect(startBtn).toBeFalsy();
  });

  it('renders start button when app is stopped', async () => {
    await setUp({
      state: {
        label: 'Stopped',
        indicator: null,
        actions: { restart: false, stop: false, start: true, restage: false },
      },
    });

    const root: HTMLElement = fixture.nativeElement;
    const startBtn = root.querySelector('button[name="start"]');
    const stopBtn = root.querySelector('button[name="stop"]');

    expect(startBtn).toBeTruthy();
    expect(stopBtn).toBeFalsy();
  });

  // aria-disabled, not disabled: the dialog gives focus back to the button that
  // opened it, and a disabled button would drop it to the page (WCAG 2.4.3).
  it('turns the action buttons off, still focusable, while an action runs', async () => {
    // Busy state used to come from ngrx updatingSection$.restaging; the
    // action service now owns its own inFlight signal so external state
    // can never strand the buttons. The test drives the new signal
    // directly.
    const { actionsMock } = await setUp({
      state: {
        label: 'Running',
        indicator: null,
        actions: { restart: true, stop: true, start: false, restage: true },
      },
      inFlight: true,
    });

    const root: HTMLElement = fixture.nativeElement;
    for (const name of ['restart', 'stop', 'restage'] as const) {
      const button = root.querySelector(`button[name="${name}"]`) as HTMLButtonElement;
      expect(button.disabled, name).toBe(false);
      expect(button.getAttribute('aria-disabled'), name).toBe('true');
      button.click();
      expect(actionsMock[name], name).not.toHaveBeenCalled();
    }
  });

  it('keeps focus on the button when Stop becomes Start', async () => {
    const { appState, actionsMock } = await setUp({
      state: { label: 'Running', indicator: null, actions: { restart: true, stop: true, start: false, restage: true } },
    });
    const root: HTMLElement = fixture.nativeElement;
    document.body.appendChild(root);
    const button = root.querySelector('button[name="stop"]') as HTMLButtonElement;
    button.click();
    expect(actionsMock.stop).toHaveBeenCalledTimes(1);
    button.focus();
    appState.set({ label: 'Stopped', indicator: null, actions: { restart: false, stop: false, start: true, restage: false } });
    await fixture.whenStable();
    expect(document.activeElement).toBe(button);
    expect(button.name).toBe('start');
    expect(button.getAttribute('aria-label')).toBe('Start');
    button.click();
    expect(actionsMock.start).toHaveBeenCalledTimes(1);
    expect(actionsMock.stop).toHaveBeenCalledTimes(1);
  });

  it('enables Visit only for a started app with a route', async () => {
    await setUp({ url: 'https://app.example.test', running: true });
    const visit = fixture.nativeElement.querySelector('a[aria-label="Visit"]') as HTMLAnchorElement;
    expect(visit.getAttribute('href')).toBe('https://app.example.test');
    expect(visit.classList.contains('pointer-events-none')).toBe(false);
  });

  it('disables Visit while the app is stopped', async () => {
    await setUp({ url: 'https://app.example.test', running: false });
    const visit = fixture.nativeElement.querySelector('a[aria-label="Visit"]') as HTMLAnchorElement;
    expect(visit.classList.contains('pointer-events-none')).toBe(true);
  });

  it.each([
    ['a stopped app', { url: 'https://app.example.test', running: false }],
    ['an app without a route to open', { url: null, running: true }],
  ])('leaves %s without a Visit link to follow by keyboard', async (_name, overrides) => {
    await setUp(overrides);
    const visit = fixture.nativeElement.querySelector('a[aria-label="Visit"]') as HTMLAnchorElement;
    expect(visit.hasAttribute('href')).toBe(false);
    expect(visit.getAttribute('aria-disabled')).toBe('true');
    // Without an address the element is no link by itself, and may not have a name.
    expect(visit.getAttribute('role')).toBe('link');
  });
});
