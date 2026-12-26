import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, Input, provideZonelessChangeDetection, CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { Observable, Subject, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { ApplicationDeploySourceTypes } from '../../applications/deploy-application/deploy-application-steps.types';
import { EndpointDataRegistry } from '../../../services/endpoint-data/endpoint-data.registry';
import { StApp } from '../../../services/endpoint-data/stratos-types';
import { CardCfRecentAppsComponent } from '../card-cf-recent-apps/card-cf-recent-apps.component';
import { CFHomeCardComponent } from "./cfhome-card.component";

describe('CFHomeCardComponent', () => {
  let component: CFHomeCardComponent;
  let fixture: ComponentFixture<CFHomeCardComponent>;

  // Mock services
  const mockAppDeploySourceTypes = {
    types: signal([])
  };

  const mockEndpointDataService = {
    appCount: signal(0),
    orgCount: signal(0),
    routeCount: signal(0),
    isLoading: signal(false),
    lastFetched: signal(null as Date | null),
    loaded: signal(false),
  };

  const mockEndpointDataRegistry = {
    acquire: vi.fn(() => mockEndpointDataService),
    release: vi.fn(),
    configure: vi.fn(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        CFHomeCardComponent,
      ],
      providers: [
        provideZonelessChangeDetection(),
        { provide: EndpointDataRegistry, useValue: mockEndpointDataRegistry },
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA]
    })
    .overrideComponent(CFHomeCardComponent, {
      set: {
        providers: [
          { provide: ApplicationDeploySourceTypes, useValue: mockAppDeploySourceTypes },
        ],
      },
    })
    .compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(CFHomeCardComponent);
    component = fixture.componentInstance;
    // The inputs the home page sets. No render: that needs the endpoint data.
    fixture.componentRef.setInput('endpoint', { guid: 'test-guid' });
    fixture.componentRef.setInput('layout', { x: 1, y: 1 });
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

// Stands in for the recent-apps card so the spec sees exactly the list the
// home card hands it.
@Component({
  selector: 'app-card-cf-recent-apps',
  standalone: true,
  template: `@for (app of allApps ?? []; track app.metadata.guid) {<span class="stub-app">{{ app.entity.name }}:{{ app.entity.state }}</span>}`,
})
class StubRecentAppsComponent {
  @Input() allApps!: any[];
  @Input() hideWhenEmpty = false;
  @Input() dateMode!: string;
  @Input() showDate = true;
  @Input() maxRows = 10;
  @Input() mode!: string;
  @Input() endpoint!: string;
  @Input() placeholderMode = false;
}

describe('CFHomeCardComponent follows the endpoint data (#6021)', () => {
  const app = (state: string): StApp =>
    ({ guid: 'app-1', name: 'one', state, updatedAt: '2026-01-01T00:00:00Z' } as StApp);

  let fixture: ComponentFixture<CFHomeCardComponent>;
  let eds: {
    appCount: ReturnType<typeof signal<number>>;
    orgCount: ReturnType<typeof signal<number>>;
    routeCount: ReturnType<typeof signal<number>>;
    recentApps: ReturnType<typeof signal<StApp[]>>;
    lastFetched: ReturnType<typeof signal<Date | null>>;
    loaded: ReturnType<typeof signal<boolean>>;
    errors: ReturnType<typeof signal<{ resource: string; message: string }[]>>;
    load: ReturnType<typeof vi.fn<() => Observable<void>>>;
  };

  beforeEach(async () => {
    // Warm cache: load() resolves at once, as on a revisit of the home page.
    eds = {
      appCount: signal(1),
      orgCount: signal(1),
      routeCount: signal(0),
      recentApps: signal([app('STARTED')]),
      lastFetched: signal<Date | null>(new Date()),
      loaded: signal(false),
      errors: signal<{ resource: string; message: string }[]>([]),
      load: vi.fn<() => Observable<void>>(),
    };
    await TestBed.configureTestingModule({
      imports: [CFHomeCardComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: EndpointDataRegistry, useValue: { acquire: () => eds, release: vi.fn() } },
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
    })
      .overrideComponent(CFHomeCardComponent, {
        set: { providers: [{ provide: ApplicationDeploySourceTypes, useValue: mockTypes }] },
      })
      .overrideComponent(CFHomeCardComponent, {
        remove: { imports: [CardCfRecentAppsComponent] },
        add: { imports: [StubRecentAppsComponent] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(CFHomeCardComponent);
    fixture.componentRef.setInput('endpoint', { guid: 'test-guid' });
    fixture.componentRef.setInput('layout', { x: 1, y: 1 });
    fixture.componentInstance.load().subscribe();
    await fixture.whenStable();
  });

  const mockTypes = { types: signal([]) };
  const shown = () => Array.from(fixture.nativeElement.querySelectorAll('.stub-app'))
    .map((el: any) => el.textContent);
  const noApps = () => fixture.nativeElement.querySelector('.cf-home-card__no-apps');

  it('shows a state change made after load', async () => {
    expect(shown()).toEqual(['one:STARTED']);
    eds.recentApps.set([app('STOPPED')]);
    await fixture.whenStable();
    expect(shown()).toEqual(['one:STOPPED']);
  });

  it('shows the no-apps message when the last app is deleted', async () => {
    expect(noApps()).toBeNull();
    eds.recentApps.set([]);
    eds.appCount.set(0);
    await fixture.whenStable();
    expect(noApps()).not.toBeNull();
  });

  it('waits for the first load to settle when the cache is cold', async () => {
    eds.lastFetched.set(null);
    const emitted: boolean[] = [];
    fixture.componentInstance.load().subscribe(v => emitted.push(v));
    await fixture.whenStable();
    expect(emitted).toEqual([]);

    // A failed load settles without stamping lastFetched; the card must still proceed.
    eds.loaded.set(true);
    await fixture.whenStable();
    expect(emitted).toEqual([true]);
  });

  // Another page can ask before the endpoint is connected: the data is
  // shared, and so is the failure.
  it('loads again when the load before it failed, also when that fails too', async () => {
    eds.lastFetched.set(null);
    eds.loaded.set(true);
    const answer = new Subject<void>();
    eds.load.mockReturnValue(answer);
    const emitted: boolean[] = [];
    fixture.componentInstance.load().subscribe(v => emitted.push(v));
    expect(eds.load).toHaveBeenCalledTimes(1);
    answer.next();
    expect(emitted).toEqual([]);
    answer.complete();
    expect(emitted).toEqual([true]);

    eds.load.mockReturnValue(throwError(() => new Error('timeout')));
    fixture.componentInstance.load().subscribe(v => emitted.push(v));
    expect(emitted).toEqual([true, true]);
  });

  it('asks nothing when the data is there', () => {
    expect(eds.load).not.toHaveBeenCalled();
  });

  const failure = () => fixture.nativeElement.querySelector('[data-test="cf-card-failure"]');

  it('shows "-" and the reason for a count that failed to load', async () => {
    eds.errors.set([{ resource: 'orgs', message: 'x509: certificate has expired' }]);
    await fixture.whenStable();
    const card = fixture.componentInstance;
    expect(card.orgCount()).toBeNull();
    expect(card.appCount()).toBe(1);
    expect(card.routeCount()).toBe(0);
    expect(failure()?.textContent).toContain('Failed to load: x509: certificate has expired');
  });

  it('shows "-" for every count when the endpoint cannot be reached', async () => {
    eds.errors.set(['orgs', 'apps', 'routes'].map(resource => ({ resource, message: 'unreachable' })));
    await fixture.whenStable();
    const card = fixture.componentInstance;
    expect([card.appCount(), card.orgCount(), card.routeCount()]).toEqual([null, null, null]);
    expect(failure()?.textContent).toContain('Failed to load: unreachable');
  });

  it('shows the counts and no failure line after a full load', () => {
    const card = fixture.componentInstance;
    expect([card.appCount(), card.orgCount(), card.routeCount()]).toEqual([1, 1, 0]);
    expect(failure()).toBeNull();
  });
});
