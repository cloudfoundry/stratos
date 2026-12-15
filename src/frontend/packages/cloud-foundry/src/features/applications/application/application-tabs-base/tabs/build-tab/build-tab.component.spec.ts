import { HttpRequest } from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, input, provideZonelessChangeDetection, signal, WritableSignal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ActivatedRoute } from '@angular/router';
import { APP_SUMMARY_CARDS, CurrentUserPermissionsService, StratosAppSummaryCardMetadata } from '@stratosui/core';
import { getGitHubAPIURL, GITHUB_API_URL, GitDataService } from '@stratosui/git';
import { BehaviorSubject, throwError } from 'rxjs';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { generateTestApplicationServiceProvider, generateCfStoreModules, ApplicationStateService, ApplicationEnvVarsHelper } from '@test-framework/cf';
import { testSCFEndpointGuid } from '@stratosui/store/testing';
import { AppApplicationActionsService } from '../../../../../../shared/services/application-actions.service';
import { CardAppInstancesComponent } from '../../../../../../shared/components/cards/card-app-instances/card-app-instances.component';
import { ApplicationService } from '../../../../application.service';
import { AppDetailDataService } from '../../../../app-detail-data.service';
import { BuildTabComponent } from './build-tab.component';
import { ViewBuildpackComponent } from "./view-buildpack/view-buildpack.component";

// Signals a test drives; anything left out keeps the default below.
interface DataSignals {
  stratosProject?: WritableSignal<unknown>;
  app?: WritableSignal<unknown>;
  space?: WritableSignal<unknown>;
  labels?: Record<string, string>;
}

function makeDataServiceStub({
  stratosProject = signal(null),
  app = signal({ entity: { instances: 1 } }),
  space = signal(undefined),
  labels = {},
}: DataSignals = {}) {
  return {
    // Minimal app-detail so the Summary template's `@if (data.appDetail())`
    // block renders (the scale card + accordion both live inside it).
    appDetail: signal({
      app: { guid: 'app-1', state: 'STARTED', createdAt: null, routes: [], labels, spaceGuid: 'sp-1', cnsiGuid: 'cnsi-1' },
      pkg: null,
      process: null,
      droplet: null,
      build: null,
    }).asReadonly(),
    app: app.asReadonly(),
    summary: signal(undefined).asReadonly(),
    stats: signal([]).asReadonly(),
    envVars: signal(undefined).asReadonly(),
    space: space.asReadonly(),
    org: signal(undefined).asReadonly(),
    domains: signal([]).asReadonly(),
    loading: signal({ app: false, stats: false, envVars: false, space: false, org: false, domains: false }).asReadonly(),
    errors: signal({ app: null, stats: null, envVars: null, space: null, org: null, domains: null }).asReadonly(),
    running: signal(false).asReadonly(),
    url: signal(null).asReadonly(),
    stratosProject: stratosProject.asReadonly(),
    state: signal({ status: 'UNKNOWN' }).asReadonly(),
    fetching: signal(false).asReadonly(),
    lastPolledAt: signal(null).asReadonly(),
    // Reads exercised by the merged-in InstancesAccordionComponent (its
    // tab-scoped services instantiate when the accordion renders, even
    // while collapsed). Mirrors the accordion's own spec data stub.
    statsFetchedAt: signal(null).asReadonly(),
    usageHistory: signal(new Map()).asReadonly(),
    serviceBindingsCount: signal(0).asReadonly(),
    stratosProjectSource: signal(null).asReadonly(),
    raiseFocusPriority: vi.fn(() => vi.fn()),
    setStatsPollMs: vi.fn(),
    cnsiGuid: 'cnsi-1',
    appGuid: 'app-1',
    refresh: () => Promise.resolve(),
  };
}
// A card an extension adds to the Summary tab.
@Component({ selector: 'app-test-extension-card', template: '<p data-test="ext-card">{{ cfGuid() }}/{{ appGuid() }}</p>' })
class TestExtensionCardComponent {
  readonly cfGuid = input('');
  readonly appGuid = input('');
}

@Component({ selector: 'app-test-unsure-card', template: '' })
class UnsureExtensionCardComponent {
  readonly cfGuid = input('');
  readonly appGuid = input('');
}

describe('BuildTabComponent', () => {
  let component: BuildTabComponent;
  let fixture: ComponentFixture<BuildTabComponent>;

  const appId = '4e4858c4-24ab-4caf-87a8-7703d1da58a0';
  const cfId = testSCFEndpointGuid;

  const configure = (signals: DataSignals = {}, cards: StratosAppSummaryCardMetadata[] = []) => TestBed.configureTestingModule({
      imports: [
        BuildTabComponent,
        ViewBuildpackComponent,
        ...generateCfStoreModules(),
        HttpClientTestingModule,
      ],
      providers: [
        generateTestApplicationServiceProvider(cfId, appId),
        ApplicationStateService,
        ApplicationEnvVarsHelper,
        // BuildTab reads actions.inFlight() to drive the status-card pulse
        // animation. The mock exposes a readonly Signal so the template
        // binding {{ actions.inFlight() }} resolves without injecting the
        // real action service (which depends on parent-scoped providers).
        {
          provide: AppApplicationActionsService,
          useValue: { inFlight: signal(false).asReadonly() },
        },
        { provide: AppDetailDataService, useFactory: () => makeDataServiceStub(signals) },
        { provide: APP_SUMMARY_CARDS, useValue: cards },
        { provide: GITHUB_API_URL, useFactory: getGitHubAPIURL },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: {},
              queryParams: {}
            }
          }
        },
        provideZonelessChangeDetection(),
      ]
    }).compileComponents();

  afterEach(() => {
    fixture?.destroy();
  });

  describe('without a deployed project', () => {
    beforeEach(async () => {
      await configure();
      fixture = TestBed.createComponent(BuildTabComponent);
      component = fixture.componentInstance;
      await fixture.whenStable();
    });

    it('should be created', () => {
      expect(component).toBeTruthy();
    });

    // A card was read part by part, with no name for the whole: a screen
    // reader user did not hear where "Application Info" began or ended. Each
    // card with a heading is a group named by its heading.
    it('names each card with a heading as a group', () => {
      const cards = Array.from(fixture.nativeElement.querySelectorAll('.card')) as HTMLElement[];
      const titled = cards.filter(c => c.querySelector(':scope > .card-header h3'));
      expect(titled.length).toBeGreaterThan(0);
      for (const card of titled) {
        const h3 = card.querySelector(':scope > .card-header h3') as HTMLElement;
        expect(card.getAttribute('role'), h3.textContent!).toBe('group');
        expect(h3.id, h3.textContent!).not.toBe('');
        expect(card.getAttribute('aria-labelledby')).toBe(h3.id);
      }
    });

    // Application Info and Health Check hold no link, so the keyboard passed
    // them by. A card with no control of its own is a Tab stop.
    it('gives each named card without a control a Tab stop', async () => {
      await new Promise(resolve => setTimeout(resolve));
      const cards = Array.from(fixture.nativeElement.querySelectorAll('.card[role="group"]')) as HTMLElement[];
      expect(cards.length).toBeGreaterThan(0);
      for (const card of cards) {
        const name = card.querySelector('h3')!.textContent!;
        const hasControl = !!card.querySelector('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])');
        expect(card.getAttribute('tabindex'), name).toBe(hasControl ? null : '0');
      }
      expect(cards.some(c => c.getAttribute('tabindex') === '0')).toBe(true);
    });

    it('renders the instances accordion', () => {
      expect(fixture.nativeElement.querySelector('app-instances-accordion')).toBeTruthy();
    });

    it('shows an empty labels placeholder', () => {
      const item = Array.from(fixture.nativeElement.querySelectorAll('app-metadata-item'))
        .find((el: any) => el.getAttribute('label') === 'Labels') as HTMLElement;
      expect(item.textContent).toContain('—');
    });

    it('renders the scale card with actions enabled', () => {
      const card = fixture.debugElement.query(By.directive(CardAppInstancesComponent));
      expect(card).toBeTruthy();
      expect(card.componentInstance.showActions()).toBe(true);
    });
  });

  describe('extension cards', () => {
    it('renders extension cards after the built-in cards', async () => {
      await configure({}, [{ component: TestExtensionCardComponent }]);
      fixture = TestBed.createComponent(BuildTabComponent);
      await fixture.whenStable();

      const card = fixture.nativeElement.querySelector('[data-test="ext-card"]') as HTMLElement;
      expect(card).toBeTruthy();
      // The card is given the app's own guids.
      const app = TestBed.inject(ApplicationService);
      expect(card.textContent).toBe(`${app.cfGuid}/${app.appGuid}`);
      const uptime = fixture.nativeElement.querySelector('app-card-app-uptime') as HTMLElement;
      expect(uptime.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('leaves out a card that says it is hidden, and shows it when it says otherwise', async () => {
      const hidden = new BehaviorSubject(true);
      await configure({}, [{ component: TestExtensionCardComponent, hidden: () => hidden }]);
      fixture = TestBed.createComponent(BuildTabComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('[data-test="extension-cards"]')).toBeNull();

      hidden.next(false);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('[data-test="ext-card"]')).toBeTruthy();
    });

    it.each([
      ['fails', () => throwError(() => new Error('no'))],
      ['throws', () => { throw new Error('no'); }],
    ])('leaves out a card whose hidden check %s, and only that one', async (_name, hidden) => {
      await configure({}, [{ component: UnsureExtensionCardComponent, hidden }, { component: TestExtensionCardComponent }]);
      fixture = TestBed.createComponent(BuildTabComponent);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('app-test-unsure-card')).toBeNull();
      expect(fixture.nativeElement.querySelectorAll('[data-test="ext-card"]')).toHaveLength(1);
    });

    it('renders no extension card when none declared', async () => {
      await configure();
      fixture = TestBed.createComponent(BuildTabComponent);
      await fixture.whenStable();

      expect(fixture.nativeElement.querySelector('[data-test="extension-cards"]')).toBeNull();
      expect(fixture.nativeElement.querySelector('[data-test="ext-card"]')).toBeNull();
    });
  });

  it('shows application label keys and values', async () => {
    await configure({ labels: { 'example.com/team': 'platform', empty: '' } });
    fixture = TestBed.createComponent(BuildTabComponent);
    await fixture.whenStable();
    const item = Array.from(fixture.nativeElement.querySelectorAll('app-metadata-item'))
      .find((el: any) => el.getAttribute('label') === 'Labels') as HTMLElement;
    expect(item.textContent).toContain('example.com/team=platform');
    expect(item.textContent).toContain('empty=');
  });

  // The repository links bind gitRepo$ with the async pipe, so a failed
  // lookup must end the stream rather than throw into the template.
  describe('with a git deployed project', () => {
    const project = {
      deploySource: { type: 'gitscm', scm: 'github', project: 'org/missing', branch: 'main', commit: 'abc', endpointGuid: '' },
    };

    beforeEach(async () => {
      await configure({ stratosProject: signal(project) });
      fixture = TestBed.createComponent(BuildTabComponent);
      component = fixture.componentInstance;
      await fixture.whenStable();
    });

    it('ends gitRepo$ without an error when the repository lookup fails', async () => {
      const events: string[] = [];
      component.gitRepo$.subscribe({
        next: () => events.push('next'),
        error: () => events.push('error'),
        complete: () => events.push('complete'),
      });
      await fixture.whenStable();
      TestBed.inject(HttpTestingController)
        .expectOne('https://api.github.com/repos/org/missing')
        .flush('nope', { status: 404, statusText: 'Not Found' });
      await fixture.whenStable();

      expect(events).not.toContain('error');
      expect(events).not.toContain('next');
    });
  });

  // App and env var refreshes hand the tab an equal deploy source again. The
  // git lookups depend only on that source, so a failed lookup is not
  // retried on every refresh.
  describe('when the space does not allow env var reads', () => {
    let canSee: WritableSignal<boolean>;

    beforeEach(async () => {
      canSee = signal(false);
      await configure({
        stratosProject: signal({ deploySource: { type: 'docker', dockerImage: 'img' } }),
        app: signal({ entity: { instances: 1, docker_image: 'img' } }),
        space: signal({ guid: 'space-1' }),
      });
      vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockReturnValue(canSee);
      fixture = TestBed.createComponent(BuildTabComponent);
      component = fixture.componentInstance;
      await fixture.whenStable();
    });

    it('shows the deploy source as not available until the permission holds', async () => {
      const seen: ({ type?: string } | null)[] = [];
      const sub = component.deploySource$.subscribe(v => seen.push(v));
      await fixture.whenStable();
      expect(seen.at(-1)?.type).toBe('not-available');
      canSee.set(true);
      await fixture.whenStable();
      expect(seen.at(-1)?.type).toBe('docker');
      sub.unsubscribe();
    });
  });

  describe('when the app refreshes after a failed git lookup', () => {
    const source = { type: 'gitscm', scm: 'github', project: 'org/missing', branch: 'main', commit: 'abc', endpointGuid: '' };
    const repoUrl = 'https://api.github.com/repos/org/missing';
    const commitUrl = 'https://api.github.com/repos/org/missing/commits/abc';
    const isRepo = (req: HttpRequest<unknown>) => req.urlWithParams === repoUrl;
    const isCommit = (req: HttpRequest<unknown>) => req.urlWithParams === commitUrl;
    const notFound = { status: 404, statusText: 'Not Found' };
    let stratosProject: WritableSignal<unknown>;
    let app: WritableSignal<unknown>;

    beforeEach(async () => {
      stratosProject = signal({ deploySource: { ...source } });
      app = signal({ entity: { instances: 1 } });
      // The deploy source shows once the space allows env var reads.
      await configure({ stratosProject, app, space: signal({ guid: 'space-1' }) });
      vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockReturnValue(signal(true));
      fixture = TestBed.createComponent(BuildTabComponent);
      component = fixture.componentInstance;
      await fixture.whenStable();
    });

    it('looks the repository and the commit up once while the source stays the same', async () => {
      const httpMock = TestBed.inject(HttpTestingController);
      const subs = [
        component.gitRepo$.subscribe({ error: () => undefined }),
        component.deploySource$.subscribe(),
      ];
      await fixture.whenStable();
      const repoRequests = httpMock.match(isRepo);
      const commitRequests = httpMock.match(isCommit);
      expect(repoRequests.length).toBe(1);
      expect(commitRequests.length).toBe(1);
      repoRequests.forEach(r => r.flush('nope', notFound));
      commitRequests.forEach(r => r.flush('nope', notFound));
      await fixture.whenStable();

      for (let i = 0; i < 3; i++) {
        stratosProject.set({ deploySource: { ...source } });
        app.set({ entity: { instances: 1 } });
        await fixture.whenStable();
      }

      expect(httpMock.match(isRepo).length).toBe(0);
      expect(httpMock.match(isCommit).length).toBe(0);
      subs.forEach(sub => sub.unsubscribe());
    });
  });

  // The repository and branch links both read the repository lookup.
  describe('with a git deployed project on show', () => {
    const source = { type: 'gitscm', scm: 'github', project: 'org/repo', branch: 'main', commit: 'abc', endpointGuid: '' };

    it('looks the repository up once for all its links', async () => {
      await configure({
        stratosProject: signal({ deploySource: { ...source } }),
        app: signal({ entity: { instances: 1 } }),
        space: signal({ guid: 'space-1' }),
      });
      vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockReturnValue(signal(true));
      const getRepository = vi.spyOn(TestBed.inject(GitDataService), 'getRepository');
      fixture = TestBed.createComponent(BuildTabComponent);
      await fixture.whenStable();

      expect(fixture.nativeElement.textContent).toContain('org/repo');
      expect(getRepository).toHaveBeenCalledTimes(1);
    });
  });
});
