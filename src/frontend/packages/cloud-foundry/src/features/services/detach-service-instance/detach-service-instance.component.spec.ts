import { DatePipe } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, Router } from '@angular/router';
import { of } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { PageHistoryService, SteppersComponent, TabNavService } from '@stratosui/core';
import { EntityCatalogHelper, EntityCatalogHelpers } from '@stratosui/store';
import { CloudFoundryTestingModule, pageHeading } from "@test-framework/cf";
import { createBasicStoreModule, STORE_TEST_PROVIDERS } from '@stratosui/store/testing';
import { StServiceCredentialBinding } from '../../../services/endpoint-data/stratos-types';
import { DetachServiceInstanceComponent } from "./detach-service-instance.component";

const cfGuid = 'test-cf-guid';
const serviceInstanceId = 'test-service-instance-id';

function configureModule(routerStub: { navigate: ReturnType<typeof vi.fn> }) {
  TestBed.resetTestingModule();
  return TestBed.configureTestingModule({
    imports: [
      DetachServiceInstanceComponent,
      createBasicStoreModule(),
      CloudFoundryTestingModule,
    ],
    providers: [
      ...STORE_TEST_PROVIDERS,
      DatePipe,
      TabNavService,
      provideHttpClient(),
      provideHttpClientTesting(),
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            params: { serviceInstanceId, endpointId: cfGuid },
            queryParams: {},
          },
        },
      },
      // events: the stepper host instantiates the root RoutingHistoryService,
    // whose constructor subscribes to router.events. Spread keeps the same
    // navigate spy reference the tests assert on.
    { provide: Router, useValue: { events: of(), ...routerStub } },
    // The page header's history needs a whole router.
    { provide: PageHistoryService, useValue: { previous: signal(null), current: signal(null), returnPage: signal(null) } },
      provideZonelessChangeDetection(),
      provideNoopAnimations(),
    ],
  }).compileComponents();
}

function makeBinding(guid: string, appName: string): StServiceCredentialBinding {
  return {
    guid,
    cnsiGuid: cfGuid,
    type: 'app',
    serviceInstance: { guid: serviceInstanceId },
    app: { guid: `app-${guid}`, name: appName },
    createdAt: '2026-05-09T00:00:00Z',
  };
}

describe('DetachServiceInstanceComponent', () => {
  let component: DetachServiceInstanceComponent;
  let fixture: ComponentFixture<DetachServiceInstanceComponent>;
  let routerStub: { navigate: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    routerStub = { navigate: vi.fn().mockResolvedValue(true) };
    await configureModule(routerStub);
    const ech = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(ech);
  });

  it('should create', () => {
    fixture = TestBed.createComponent(DetachServiceInstanceComponent);
    component = fixture.componentInstance;
    expect(component).toBeTruthy();
  });

  // Until there is a name, and when there never is one, the heading says
  // what kind of page it is: it is never empty (WCAG 1.3.1).
  it('has a page heading without the instance', async () => {
    fixture = TestBed.createComponent(DetachServiceInstanceComponent);
    await fixture.whenStable();
    expect(pageHeading(fixture)).toBe('Unbind apps');
  });
});

// Stage 6 of the services-domain signal+V3 slice: confirmStepHandle.submit
// fires a v3 DELETE per binding via writeWithJob and tracks each row's
// outcome via signals. Replaces the prior ngrx
// ServiceActionHelperService.detachServiceBinding fan-out + the
// AppActionMonitorComponent ngrx-coupled progress display.
describe('DetachServiceInstanceComponent.confirmStepHandle.submit (v3 + writeWithJob)', () => {
  let routerStub: { navigate: ReturnType<typeof vi.fn> };

  async function bootstrap(bindings: StServiceCredentialBinding[]) {
    routerStub = { navigate: vi.fn().mockResolvedValue(true) };
    await configureModule(routerStub);
    const ech = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(ech);

    const fixture = TestBed.createComponent(DetachServiceInstanceComponent);
    const component = fixture.componentInstance;
    // Render first so the <app-detach-apps> child mounts and runs its
    // initial "empty selection" emit; setSelectedBindings then overrides with
    // the test's chosen bindings (mirroring the user's Step 1 selection).
    await fixture.whenStable();
    component.setSelectedBindings(bindings);
    return { fixture, component, httpMock: TestBed.inject(HttpTestingController) };
  }

  it('names the status column with text, not only an aria-label', async () => {
    const { fixture } = await bootstrap([makeBinding('bind-1', 'app-1')]);
    // Show the Confirm step, which holds the bindings table.
    (fixture.debugElement.query(By.directive(SteppersComponent)).componentInstance as SteppersComponent).currentIndex.set(1);
    await fixture.whenStable();
    const status = (fixture.nativeElement as HTMLElement).querySelector('.detach-service-instance__monitor thead th');
    expect(status?.textContent?.trim()).toBe('Status');
    expect(status?.hasAttribute('aria-label')).toBe(false);
  });

  it('all-success: each binding resolves COMPLETE, status flips to success', async () => {
    const b1 = makeBinding('bind-1', 'app-1');
    const b2 = makeBinding('bind-2', 'app-2');
    const { component, httpMock } = await bootstrap([b1, b2]);

    // strict: this component's confirmStepHandle literal always defines submit
    // (SignalStepHandle.submit is optional on the interface, present here).
    const submitPromise = component.confirmStepHandle.submit!();
    // Both DELETEs fire in parallel.
    const reqs = httpMock.match(`/pp/v1/cf/service_bindings/${cfGuid}/bind-1`)
      .concat(httpMock.match(`/pp/v1/cf/service_bindings/${cfGuid}/bind-2`));
    expect(reqs.length).toBe(2);
    expect(reqs.every(r => r.request.method === 'DELETE')).toBe(true);
    reqs.forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));

    await submitPromise;
    const rows = component.rows();
    expect(rows.find(r => r.guid === 'bind-1')?.status).toBe('success');
    expect(rows.find(r => r.guid === 'bind-2')?.status).toBe('success');

    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });

  it('mixed: one binding fails with FAILED job, the other succeeds', async () => {
    const b1 = makeBinding('bind-ok', 'app-1');
    const b2 = makeBinding('bind-bad', 'app-2');
    const { component, httpMock } = await bootstrap([b1, b2]);

    // strict: confirmStepHandle literal always defines submit (optional on the interface).
    const submitPromise = component.confirmStepHandle.submit!();
    const okReq = httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/bind-ok`);
    const badReq = httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/bind-bad`);

    okReq.flush({}, { status: 200, statusText: 'OK' });
    // 202 handoff that polls to FAILED → writeWithJob throws StratosJobError
    badReq.flush(
      { id: 'job-bad', state: 'PROCESSING', startedAt: '2026-05-09T00:00:00Z' },
      { status: 202, statusText: 'Accepted' },
    );
    await Promise.resolve();
    const poll = httpMock.expectOne('/pp/v1/stratos/jobs/job-bad');
    poll.flush(
      {
        id: 'job-bad',
        state: 'FAILED',
        startedAt: '2026-05-09T00:00:00Z',
        updatedAt: '2026-05-09T00:00:01Z',
        errors: [{ code: 'cf.service_binding.delete', message: 'binding still referenced' }],
      },
      { status: 200, statusText: 'OK' },
    );

    await submitPromise;
    const rows = component.rows();
    expect(rows.find(r => r.guid === 'bind-ok')?.status).toBe('success');
    const failedRow = rows.find(r => r.guid === 'bind-bad');
    expect(failedRow?.status).toBe('error');
    expect(failedRow?.errorMessage).toContain('binding still referenced');

    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });

  it('shows the broker detail when a delete fails on the fast path', async () => {
    const { component, httpMock } = await bootstrap([makeBinding('bind-bad', 'app-1')]);

    const submitPromise = component.confirmStepHandle.submit!();
    httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/bind-bad`).flush(
      {
        state: 'FAILED',
        errors: [{ code: 'cf.v3.10009', message: 'CF-UnableToPerform', detail: 'unbind could not be completed: <b>binding still referenced</b>' }],
      },
      { status: 502, statusText: 'Bad Gateway' },
    );

    await submitPromise;
    const failedRow = component.rows().find(r => r.guid === 'bind-bad');
    expect(failedRow?.status).toBe('error');
    expect(failedRow?.errorMessage).toBe('unbind could not be completed: binding still referenced');

    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });

  it('marks a binding whose unbind ended with an unknown result as unknown, not success', async () => {
    const { component, httpMock } = await bootstrap([makeBinding('bind-u', 'app-1')]);

    const submitPromise = component.confirmStepHandle.submit!();
    httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/bind-u`).flush(
      { id: 'job-u', state: 'PROCESSING', startedAt: '2026-05-09T00:00:00Z' },
      { status: 202, statusText: 'Accepted' },
    );
    await Promise.resolve();
    // The backend no longer knows the job: ended, result unknown.
    httpMock.expectOne('/pp/v1/stratos/jobs/job-u').flush(null, { status: 404, statusText: 'Not Found' });

    await submitPromise;
    const row = component.rows().find(r => r.guid === 'bind-u');
    expect(row?.status).toBe('unknown');
    expect(row?.errorMessage).toBe(
      'Unbind "app-1": the operation ended, but its result could not be determined. '
      + 'The service instance\'s page shows the current state.',
    );

    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });

  it('says in text how each unbind went, announces it, and links to each app', async () => {
    const { fixture, component, httpMock } = await bootstrap([makeBinding('b1', 'app-1'), makeBinding('b2', 'app-2')]);
    (fixture.debugElement.query(By.directive(SteppersComponent)).componentInstance as SteppersComponent).currentIndex.set(1);
    await fixture.whenStable();
    const step = (fixture.nativeElement as HTMLElement).querySelector('.detach-service-instance__monitor')!;
    const announced = () => step.querySelector('[role="status"]')?.textContent?.trim();
    const row = (i: number) => step.querySelectorAll('tbody tr')[i];
    expect(announced()).toBe('');
    expect(row(0).querySelector('a')?.getAttribute('href')).toBe(`/applications/${cfGuid}/app-b1`);

    const submitted = component.confirmStepHandle.submit!();
    await fixture.whenStable();
    expect(row(0).textContent).toContain('Unbinding');
    httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/b1`).flush({}, { status: 200, statusText: 'OK' });
    httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/b2`).flush(
      { state: 'FAILED', errors: [{ code: 'x', message: 'x', detail: 'still in use' }] }, { status: 502, statusText: 'Bad Gateway' });
    await submitted;
    await fixture.whenStable();

    expect(row(0).textContent).toContain('Unbound');
    expect(row(1).textContent).toContain('Failed');
    expect(row(1).textContent).toContain('still in use');
    expect(announced()).toBe('1 of 2 unbound.');

    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });

  it('navigates to /services on second click after deleteStarted', async () => {
    const { component, httpMock } = await bootstrap([makeBinding('b1', 'app-1')]);

    // First click — fires the delete.
    // strict: confirmStepHandle literal always defines submit (optional on the interface).
    const first = component.confirmStepHandle.submit!();
    httpMock.expectOne(`/pp/v1/cf/service_bindings/${cfGuid}/b1`)
      .flush({}, { status: 200, statusText: 'OK' });
    await first;

    // Second click — navigates instead of re-deleting.
    routerStub.navigate.mockClear();
    // strict: confirmStepHandle literal always defines submit (optional on the interface).
    await component.confirmStepHandle.submit!();
    expect(routerStub.navigate).toHaveBeenCalledWith(['/services']);
    httpMock.match(`/pp/v1/cf/service_bindings/${cfGuid}/b1`).forEach(r =>
      r.flush({}, { status: 200, statusText: 'OK' }),
    );
    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });

  it('safe no-op when no bindings selected', async () => {
    const { component, httpMock } = await bootstrap([]);
    // strict: confirmStepHandle literal always defines submit (optional on the interface).
    await component.confirmStepHandle.submit!();
    // No DELETE issued.
    expect(httpMock.match(req => req.url.includes('/service_bindings/')).length).toBe(0);
    httpMock.match(() => true).forEach(r => r.flush({}, { status: 200, statusText: 'OK' }));
  });
});
