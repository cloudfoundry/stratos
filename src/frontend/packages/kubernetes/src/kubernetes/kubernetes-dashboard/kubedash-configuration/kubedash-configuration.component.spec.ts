import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ActivatedRoute } from '@angular/router';

import { ConfirmationDialogService } from '../../../../../core/src/shared/components/confirmation-dialog.service';
import { TabNavService } from '../../../../../core/src/tab-nav.service';
import { seedEndpointsDataService } from '@stratosui/store/testing';

import { KubernetesBaseTestModules, kubeTestEndpoint } from '../../kubernetes.testing.module';
import { KubedashConfigurationComponent } from './kubedash-configuration.component';

describe('KubedashConfigurationComponent', () => {
  let component: KubedashConfigurationComponent;
  let fixture: ComponentFixture<KubedashConfigurationComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [KubedashConfigurationComponent, ...KubernetesBaseTestModules],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: {
                endpointId: 'anything'
              },
              queryParams: {}
            }
          }
        },
        TabNavService,
        provideHttpClient(),
        provideHttpClientTesting(),
      ]
    }).compileComponents();
  });

  let httpMock: HttpTestingController;

  beforeEach(() => {
    seedEndpointsDataService([kubeTestEndpoint]);
    fixture = TestBed.createComponent(KubedashConfigurationComponent);
    component = fixture.componentInstance;
    httpMock = TestBed.inject(HttpTestingController);
    // Let the status resource send its request.
    TestBed.tick();
  });

  const statusRequest = () => httpMock.expectOne(r => r.method === 'GET' && /\/pp\/v1\/kubedash\/[^/]+\/status$/.test(r.url));
  const configured = {
    installed: true,
    version: 'v2.0.0',
    service: { name: 'kubernetes-dashboard', namespace: 'kubernetes-dashboard' },
    serviceAccount: { metadata: { name: 'stratos-dashboard-user', namespace: 'kubernetes-dashboard' } },
  };

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('reads the dashboard status', async () => {
    expect(component.isUpdatingStatus()).toBe(true);
    statusRequest().flush(configured);
    await fixture.whenStable();

    expect(component.isUpdatingStatus()).toBe(false);
    expect(component.isDashboardConfigured()).toBe(true);
  });

  it('treats a failed status read as no status', async () => {
    statusRequest().flush('', { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();

    expect(component.isUpdatingStatus()).toBe(false);
    expect(component.dashboardStatus()).toBeNull();
  });

  it('reads the status again after an action, keeping the old one meanwhile', async () => {
    statusRequest().flush({ installed: true });
    await fixture.whenStable();

    component.doCreateServiceAccount();
    httpMock.expectOne(r => r.method === 'POST' && r.url.endsWith('/serviceAccount')).flush({});
    TestBed.tick();
    const again = statusRequest();
    expect(component.isUpdatingStatus()).toBe(true);
    expect(component.dashboardStatus()).toEqual({ installed: true });

    again.flush(configured);
    await fixture.whenStable();
    expect(component.isDashboardConfigured()).toBe(true);
  });

  // A disabled button would drop the keyboard focus to the page (WCAG 2.4.3).
  it('keeps the buttons focusable during an action, and starts no second one', async () => {
    statusRequest().flush(configured);
    await fixture.whenStable();
    const open = vi.spyOn(TestBed.inject(ConfirmationDialogService), 'open').mockReturnValue(undefined as never);
    component.isBusy.set(true);
    await fixture.whenStable();
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button.btn-primary')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      button.click();
    }
    expect(open).not.toHaveBeenCalled();
  });
});
