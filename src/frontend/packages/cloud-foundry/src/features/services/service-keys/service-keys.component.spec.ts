import { provideZonelessChangeDetection, signal, WritableSignal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';

import { answerServiceWrite, RESOLVE_PATHS, serviceWriteContract } from '@test-framework/cf';
import { ServiceKeysComponent } from './service-keys.component';
import { ServiceCatalogDataService, ServiceKeyView } from '../../../services/endpoint-data/service-catalog-data.service';
import { CfEndpointsDataService } from '../../../services/domain-data/cf-endpoints-data.service';
import { StServiceInstance } from '../../../services/endpoint-data/stratos-types';

// SignalSource triple with a static value — null instance ⇒ the component
// builds without firing the offering/bindable fetch.
function source<T>(value: T) {
  return {
    value: signal(value).asReadonly(),
    isLoading: signal(false).asReadonly(),
    error: signal(null).asReadonly(),
  };
}

const spinner = (el: HTMLElement) => el.querySelector('.animate-spin');

describe('ServiceKeysComponent — busy-state spinners', () => {
  let component: ServiceKeysComponent;
  let fixture: ComponentFixture<ServiceKeysComponent>;
  let keysVal: WritableSignal<ServiceKeyView[]>;
  let keysLoading: WritableSignal<boolean>;

  beforeEach(async () => {
    keysVal = signal<ServiceKeyView[]>([]);
    keysLoading = signal(false);

    await TestBed.configureTestingModule({
      imports: [ServiceKeysComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideNoopAnimations(),
        {
          provide: ServiceCatalogDataService,
          useValue: {
            serviceInstance: () => source(null),
            // Backed by the writable signals above so tests can drive the
            // list value + loading flag through the component's source.
            serviceKeysForInstance: () => ({
              value: keysVal.asReadonly(),
              isLoading: keysLoading.asReadonly(),
              error: signal(null).asReadonly(),
            }),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ServiceKeysComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('no spinner when idle', () => {
    expect(spinner(fixture.nativeElement)).toBeNull();
  });

  it('shows a spinner while the key list is loading (GET)', async () => {
    keysLoading.set(true);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).not.toBeNull();

    keysLoading.set(false);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).toBeNull();
  });

  it('names the key name field in the create form', async () => {
    component.isAdding.set(true);
    await fixture.whenStable();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[name="keyName"]');
    expect(input).not.toBeNull();
    expect(input!.getAttribute('aria-label')).toBe('Key name');
  });

  it('shows a spinner in the create form while creating', async () => {
    component.isAdding.set(true);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).toBeNull();

    component.creating.set(true);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).not.toBeNull();

    component.creating.set(false);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).toBeNull();
  });

  it('starts in the key name when the create form opens', async () => {
    const root = fixture.nativeElement as HTMLElement;
    document.body.appendChild(root);
    const add = root.querySelector<HTMLButtonElement>('[data-test="list-sub-nav-add"]')!;
    add.focus();
    add.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(root.querySelector('input[name="keyName"]'));
  });

  it('keeps the create form focusable while it creates', async () => {
    component.isAdding.set(true);
    component.newKeyName.set('k');
    component.creating.set(true);
    await fixture.whenStable();
    const form = (fixture.nativeElement as HTMLElement).querySelector('[subNavForm]')!;
    expect(form.querySelectorAll(':disabled').length).toBe(0);
    expect(form.querySelector('input')!.readOnly).toBe(true);
    const buttons = [...form.querySelectorAll('button')];
    expect(buttons.map(b => b.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    buttons[1].click();
    expect(component.isAdding()).toBe(true);
  });

  // A disabled button would drop the keyboard focus to the page (WCAG 2.4.3).
  it('keeps Delete focusable while it deletes, and deletes once', async () => {
    const http = TestBed.inject(HttpTestingController);
    keysVal.set([{ guid: 'k1', name: 'key-one', createdAt: '' }]);
    await fixture.whenStable();
    const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')]
      .find(b => b.textContent?.trim() === 'Delete')!;
    button.click();
    await fixture.whenStable();
    expect(button.textContent?.trim()).toBe('Deleting…');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();
    http.expectOne(r => r.method === 'DELETE');
  });

  it('shows a spinner while a key\'s credentials are loading (GET)', async () => {
    keysVal.set([{ guid: 'k1', name: 'key-one', createdAt: '' }]);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).toBeNull();

    // Expanding triggers the lazy credential GET; the request stays pending
    // under HttpTestingController, so credsLoading('k1') stays true.
    component.toggleOpen('k1');
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).not.toBeNull();
  });

  it('does not fetch credentials for a key whose creation failed, and says so', async () => {
    const http = TestBed.inject(HttpTestingController);
    keysVal.set([{ guid: 'k-f', name: 'broken', createdAt: '2026-09-05T09:12:29Z', lastOperationState: 'failed' }]);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).not.toContain('Copy all (JSON)');

    component.toggleOpen('k-f');
    await fixture.whenStable();
    http.expectNone(r => r.url.includes('/details'));
    expect(fixture.nativeElement.textContent).toContain('This key was not created, so it has no credentials.');
    expect(fixture.nativeElement.textContent).not.toContain('Failed to load credentials');
  });

  it('names the HTTP failure when credentials cannot be loaded', async () => {
    const http = TestBed.inject(HttpTestingController);
    keysVal.set([{ guid: 'k-1', name: 'ok', createdAt: '2026-09-05T09:12:29Z', lastOperationState: 'succeeded' }]);
    await fixture.whenStable();
    component.toggleOpen('k-1');
    http.expectOne(r => r.url.endsWith('/k-1/details')).flush(
      { error: 'Service key not found' }, { status: 404, statusText: 'Not Found' },
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    await fixture.whenStable();
    expect(component.credsError('k-1')).toBe('Service key not found (404)');
    expect(fixture.nativeElement.textContent).not.toContain('unknown error');
  });

  it('shows a spinner on the delete action while deleting', async () => {
    keysVal.set([{ guid: 'k1', name: 'key-one', createdAt: '' }]);
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).toBeNull();

    // Fire-and-forget: the DELETE stays pending, rowStatus('k1') === 'busy'.
    void component.deleteKey('k1');
    await fixture.whenStable();
    expect(spinner(fixture.nativeElement)).not.toBeNull();
  });
});

describe('ServiceKeysComponent — context-aware breadcrumbs', () => {
  // A managed instance carrying its space + organization (populated at the
  // summary tier the keys page fetches), so the CF trail is buildable.
  const instanceWithSpace = (): StServiceInstance => ({
    guid: 'si-1', cnsiGuid: 'cf-1', name: 'cache', type: 'managed',
    tags: [], lastOperation: {}, createdAt: '',
    space: { guid: 'sp-1', name: 'dev', organization: { guid: 'org-1', name: 'acme' } },
  } as StServiceInstance);

  function setup(
    instance: StServiceInstance | null,
    endpoints: { guid?: string; name: string }[],
  ): ServiceKeysComponent {
    TestBed.configureTestingModule({
      imports: [ServiceKeysComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: { snapshot: { params: { endpointId: 'cf-1', serviceInstanceId: 'si-1' } } } },
        {
          provide: ServiceCatalogDataService,
          useValue: {
            serviceInstance: () => source(instance),
            serviceKeysForInstance: () => source([] as ServiceKeyView[]),
          },
        },
        { provide: CfEndpointsDataService, useValue: { connectedCfList: signal(endpoints).asReadonly() } },
      ],
    });
    return TestBed.createComponent(ServiceKeysComponent).componentInstance;
  }

  it('always offers the global wall as the default (no-key) breadcrumb', () => {
    const c = setup(null, []);
    const def = c.breadcrumbs().find(b => b.key === undefined);
    expect(def?.breadcrumbs).toEqual([{ value: 'Services', routerLink: '/services' }]);
  });

  it('cf key points back to this endpoint\'s CF services tab, labelled with the endpoint name', () => {
    const c = setup(instanceWithSpace(), [{ guid: 'cf-1', name: 'prod-cf' }]);
    const cf = c.breadcrumbs().find(b => b.key === 'cf');
    expect(cf?.breadcrumbs).toEqual([
      { value: 'prod-cf', routerLink: '/cloud-foundry/cf-1/services' },
    ]);
  });

  it('space-services key renders the full endpoint -> org -> space trail to the space\'s service-instances tab', () => {
    const c = setup(instanceWithSpace(), [{ guid: 'cf-1', name: 'prod-cf' }]);
    const trail = c.breadcrumbs().find(b => b.key === 'space-services');
    expect(trail?.breadcrumbs).toEqual([
      { value: 'prod-cf', routerLink: '/cloud-foundry/cf-1/organizations' },
      { value: 'acme', routerLink: '/cloud-foundry/cf-1/organizations/org-1/spaces' },
      { value: 'dev', routerLink: '/cloud-foundry/cf-1/organizations/org-1/spaces/sp-1/service-instances' },
    ]);
  });

  it('omits the space-services trail until the instance (with its space/org) has loaded', () => {
    const c = setup(null, [{ guid: 'cf-1', name: 'prod-cf' }]);
    expect(c.breadcrumbs().find(b => b.key === 'space-services')).toBeUndefined();
  });
});

describe('ServiceKeysComponent — createKey patches the list from the response', () => {
  let component: ServiceKeysComponent;
  let fixture: ComponentFixture<ServiceKeysComponent>;
  let http: HttpTestingController;
  let listFetches: number;
  const existing: ServiceKeyView = { guid: 'k-1', name: 'first', createdAt: '2026-01-01T00:00:00Z', lastOperationState: 'succeeded' };

  beforeEach(async () => {
    listFetches = 0;
    await TestBed.configureTestingModule({
      imports: [ServiceKeysComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: { snapshot: { params: { endpointId: 'cf-1', serviceInstanceId: 'si-1' } } } },
        {
          provide: ServiceCatalogDataService,
          useValue: {
            serviceInstance: () => source(null),
            serviceKeysForInstance: () => { listFetches++; return source([existing]); },
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ServiceKeysComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
  });

  it('appends the created key from a 201 body without refetching the list', async () => {
    component.newKeyName.set('second');
    const done = component.createKey();
    http.expectOne(r => r.method === 'POST' && r.url === '/pp/v1/cf/service_keys/cf-1').flush(
      { guid: 'k-2', type: 'key', name: 'second', created_at: '2026-02-02T00:00:00Z', last_operation: { state: 'succeeded' } },
      { status: 201, statusText: 'Created' },
    );
    await done;

    expect(component.keys().map(k => k.guid)).toEqual(['k-1', 'k-2']);
    expect(component.keys()[1]).toEqual({ guid: 'k-2', name: 'second', createdAt: '2026-02-02T00:00:00Z', lastOperationState: 'succeeded' });
    expect(listFetches).toBe(1);
  });

  it('shows a failed job\'s detail in the shared error banner', async () => {
    component.newKeyName.set('broken');
    const done = component.createKey();
    http.expectOne(r => r.method === 'POST' && r.url === '/pp/v1/cf/service_keys/cf-1').flush(
      { id: 'job-1', kind: 'cf.service_key.create', state: 'RUNNING', startedAt: 't', updatedAt: 't' },
      { status: 202, statusText: 'Accepted' },
    );
    // pollJob waits its first backoff step before the first GET.
    await new Promise(resolve => setTimeout(resolve, 700));
    http.expectOne(r => r.method === 'GET' && r.url === '/pp/v1/stratos/jobs/job-1').flush({
      id: 'job-1', kind: 'cf.service_key.create', state: 'FAILED', startedAt: 't', updatedAt: 't',
      errors: [{ code: 'cf.v3.10009', message: 'CF-UnableToPerform', detail: 'The service broker returned an invalid response. Status Code: 504 Gateway Timeout' }],
    });
    await done;
    await fixture.whenStable();

    expect(component.errorMessage()).toBe(
      'Failed to create key: The service broker returned an invalid response. Status Code: 504 Gateway Timeout',
    );
    const banner = fixture.nativeElement.querySelector('.dialog-error') as HTMLElement | null;
    expect(banner?.textContent).toContain('Failed to create key: The service broker');
    expect(banner?.querySelector('.material-icons')?.textContent).toBe('warning');
    expect(component.keys().map(k => k.guid)).toEqual(['k-1']);
    expect(listFetches).toBe(1);
  });

  it('falls back to a refetch when the response is a completed job rather than the key', async () => {
    component.newKeyName.set('async');
    const done = component.createKey();
    http.expectOne(r => r.method === 'POST' && r.url === '/pp/v1/cf/service_keys/cf-1').flush(
      { state: 'COMPLETE', result: { guid: 'job-9', operation: 'service_key.create', state: 'COMPLETE' } },
      { status: 200, statusText: 'OK' },
    );
    await done;

    expect(component.keys().map(k => k.guid)).toEqual(['k-1']);
    expect(listFetches).toBe(2);
  });

  // A write that ended with an unknown result (here: a 202 without a job id)
  // is reported as such, never as created or deleted, and the list re-read.
  it('says a create ended with an unknown result and re-reads the list', async () => {
    component.newKeyName.set('maybe');
    const done = component.createKey();
    http.expectOne(r => r.method === 'POST' && r.url === '/pp/v1/cf/service_keys/cf-1').flush(null, { status: 202, statusText: 'Accepted' });
    await done;

    expect(component.errorMessage()).toBe(
      'Create key "maybe": the operation ended, but its result could not be determined. The Service Keys list shows the current state.',
    );
    expect(listFetches).toBe(2);
  });

  it('says a delete ended with an unknown result, re-reads the list and frees the row', async () => {
    const done = component.deleteKey('k-1');
    http.expectOne(r => r.method === 'DELETE' && r.url === '/pp/v1/cf/service_keys/cf-1/k-1').flush(null, { status: 202, statusText: 'Accepted' });
    await done;

    expect(component.errorMessage()).toBe(
      'Delete key "first": the operation ended, but its result could not be determined. The Service Keys list shows the current state.',
    );
    expect(listFetches).toBe(2);
    expect(component.rowStatus('k-1')).toBe('idle');
  });

  // Recorded backend answers: a sync or async broker, on either resolve
  // path, creates and deletes keys the same way. CF answers a managed key
  // create with a job, so the list is re-read rather than patched.
  for (const broker of ['sync', 'async']) {
    for (const path of RESOLVE_PATHS) {
      it(`creates a key: ${broker} broker, ${path} path`, async () => {
        component.newKeyName.set('recorded');
        const done = component.createKey();
        await answerServiceWrite(http, '/pp/v1/cf/service_keys/cf-1', serviceWriteContract(`${broker}-service-key-create`), path);
        await done;

        expect(component.errorMessage()).toBeNull();
        expect(listFetches).toBe(2);
      });

      it(`deletes a key: ${broker} broker, ${path} path`, async () => {
        const done = component.deleteKey('k-1');
        await answerServiceWrite(http, '/pp/v1/cf/service_keys/cf-1/k-1', serviceWriteContract(`${broker}-service-key-delete`), path);
        await done;

        expect(component.errorMessage()).toBeNull();
        expect(listFetches).toBe(2);
      });
    }
  }
});
