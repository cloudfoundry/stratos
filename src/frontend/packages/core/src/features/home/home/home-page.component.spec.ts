import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ApplicationRef, Component, EmbeddedViewRef, ViewContainerRef, input, provideZonelessChangeDetection, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { describe, it, expect, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { RouterTestingModule } from '@angular/router/testing';
import { createBasicStoreModule, STORE_TEST_PROVIDERS } from '@test-framework';
import {
  EndpointModel,
  EntityCatalogHelper,
  EntityCatalogHelpers,
  IUserFavoritesGroups,
  UserFavoriteManager,
  entityCatalog,
  generateStratosEntities,
} from '@stratosui/store';

import { CurrentUserPermissionsService } from '../../../core/permissions/current-user-permissions.service';
import { EndpointsService } from '../../../core/endpoints.service';
import { TabNavService } from '../../../tab-nav.service';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { HomePageComponent } from './home-page.component';
import { HomePageEndpointCardComponent } from './home-page-endpoint-card/home-page-endpoint-card.component';

function makeStubEndpointsService(disablePersistenceFeatures: boolean, endpoints: Record<string, EndpointModel> = {}): Partial<EndpointsService> {
  return {
    connectedEndpoints: signal(Object.values(endpoints).filter(ep => ep.connectionStatus === 'connected')),
    endpoints: signal(endpoints),
    disablePersistenceFeatures: signal(disablePersistenceFeatures),
    haveRegistered: signal(Object.keys(endpoints).length > 0),
    haveConnected: signal(Object.values(endpoints).some(ep => ep.connectionStatus === 'connected')),
  } as Partial<EndpointsService>;
}

function flushEffects() {
  TestBed.inject(ApplicationRef).tick();
}

describe('HomePageComponent', () => {
  let component: HomePageComponent;
  let fixture: ComponentFixture<HomePageComponent>;

  async function configureTestBed(endpointsServiceStub: Partial<EndpointsService>, favGroups?: IUserFavoritesGroups) {
    (entityCatalog as any).clear();
    const entities = generateStratosEntities();
    entities.forEach(entity => entityCatalog.register(entity));

    await TestBed.configureTestingModule({
      imports: [
        RouterTestingModule,
        NoopAnimationsModule,
        createBasicStoreModule(),
        HomePageComponent,
      ],
      providers: [
        TabNavService,
        CurrentUserPermissionsService,
        ...STORE_TEST_PROVIDERS,
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: EndpointsService, useValue: endpointsServiceStub },
        ...(favGroups ? [{ provide: UserFavoriteManager, useValue: { allFavorites: signal([favGroups, {}]) } }] : []),
      ]
    }).compileComponents();

    const helper = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(helper);
  }

  it('should be created', async () => {
    await configureTestBed(makeStubEndpointsService(false));
    fixture = TestBed.createComponent(HomePageComponent);
    component = fixture.componentInstance;
    expect(component).toBeTruthy();
  });

  it('redirects to /applications via Router when persistence features are disabled', async () => {
    await configureTestBed(makeStubEndpointsService(true));
    const router = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    fixture = TestBed.createComponent(HomePageComponent);
    flushEffects();

    expect(navigateSpy).toHaveBeenCalledWith(['applications'], { replaceUrl: true });
  });

  it('does not redirect when persistence features are enabled', async () => {
    await configureTestBed(makeStubEndpointsService(false));
    const router = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    fixture = TestBed.createComponent(HomePageComponent);
    flushEffects();

    expect(navigateSpy).not.toHaveBeenCalledWith(['applications'], expect.anything());
  });

  // The former "does not dispatch a redundant endpoint getAll on construction"
  // test guarded against an ngrx-dispatch regression. With the ngrx store
  // removed, HomePageComponent is fully signal-native (reads EndpointsService
  // observables via toSignal, never triggers endpoint loading on construction),
  // so that non-behavior is now structurally guaranteed — the test had no
  // mechanism left to assert against and was removed with the store.

  // #5588 — starred endpoints show regardless of connection state
  describe('starred endpoints vs connection state', () => {
    const downCf = {
      guid: 'ep1',
      name: 'down-cf',
      cnsi_type: 'cf',
      connectionStatus: 'disconnected',
    } as EndpointModel;

    const starredGroup = (ethereal: boolean): IUserFavoritesGroups => ({
      ep1: { ethereal, endpoint: { endpointId: 'ep1' } as any, entitiesIds: [] },
    });

    it('starred mode shows a directly starred endpoint even when disconnected', async () => {
      await configureTestBed(makeStubEndpointsService(false, { ep1: downCf }), starredGroup(false));
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      expect(component.endpoints().map(ep => ep.guid)).toEqual(['ep1']);
    });

    it('starred mode shows an endpoint with starred children (ethereal group) even when disconnected', async () => {
      await configureTestBed(makeStubEndpointsService(false, { ep1: downCf }), starredGroup(true));
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      expect(component.endpoints().map(ep => ep.guid)).toEqual(['ep1']);
    });

    it('starred mode hides endpoints that are not starred at all', async () => {
      await configureTestBed(makeStubEndpointsService(false, { ep1: downCf }), {});
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      expect(component.endpoints()).toEqual([]);
    });

    it('sorts same-type endpoints by natural name order within a group', async () => {
      const eps: Record<string, EndpointModel> = {
        ep10: { ...downCf, guid: 'ep10', name: 'cf10' },
        ep2: { ...downCf, guid: 'ep2', name: 'cf2' },
        ep1: { ...downCf, guid: 'ep1', name: 'cf1' },
      };
      const groups: IUserFavoritesGroups = Object.fromEntries(Object.keys(eps).map(g =>
        [g, { ethereal: false, endpoint: { endpointId: g } as any, entitiesIds: [] }]));
      await configureTestBed(makeStubEndpointsService(false, eps), groups);
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      expect(component.endpoints().map(ep => ep.name)).toEqual(['cf1', 'cf2', 'cf10']);
    });

    it('desc direction reverses the name tiebreak only', async () => {
      const eps: Record<string, EndpointModel> = {
        ep10: { ...downCf, guid: 'ep10', name: 'cf10' },
        ep2: { ...downCf, guid: 'ep2', name: 'cf2' },
        ep1: { ...downCf, guid: 'ep1', name: 'cf1' },
      };
      const groups: IUserFavoritesGroups = Object.fromEntries(Object.keys(eps).map(g =>
        [g, { ethereal: false, endpoint: { endpointId: g } as any, entitiesIds: [] }]));
      await configureTestBed(makeStubEndpointsService(false, eps), groups);
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      component.toggleSortDirection();
      expect(component.endpoints().map(ep => ep.name)).toEqual(['cf10', 'cf2', 'cf1']);
    });

    it('orders dup2, "dup 3", dup4 the same in favorites, all and connected modes', async () => {
      const mk = (guid: string, name: string, connectionStatus: string): EndpointModel =>
        ({ ...downCf, guid, name, connectionStatus } as EndpointModel);
      const eps: Record<string, EndpointModel> = {
        a: mk('a', 'dup4', 'connected'),
        b: mk('b', 'dup2', 'connected'),
        c: mk('c', 'dup 3', 'connected'),
        z: mk('z', 'zed', 'connected'),
      };
      // dup4 and dup 3 are direct favourites; dup2 is a child favourite
      const groups: IUserFavoritesGroups = {
        a: { ethereal: false, endpoint: { endpointId: 'a' } as any, entitiesIds: [] },
        c: { ethereal: false, endpoint: { endpointId: 'c' } as any, entitiesIds: [] },
        b: { ethereal: true, endpoint: { endpointId: 'b' } as any, entitiesIds: [] },
      };
      await configureTestBed(makeStubEndpointsService(false, eps), groups);
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      const names = () => component.endpoints().map(ep => ep.name);
      component.setShowMode('favorites');
      // direct favourites first (dup 3 < dup4), then the child favourite
      expect(names()).toEqual(['dup 3', 'dup4', 'dup2']);
      component.setShowMode('all');
      expect(names()).toEqual(['dup 3', 'dup4', 'dup2', 'zed']);
      component.setShowMode('connected');
      expect(names()).toEqual(['dup 3', 'dup4', 'dup2', 'zed']);
    });

    it('orders ungrouped dup2, "dup 3", dup4 numerically in all and connected modes', async () => {
      const mk = (guid: string, name: string): EndpointModel =>
        ({ ...downCf, guid, name, connectionStatus: 'connected' } as EndpointModel);
      const eps: Record<string, EndpointModel> = {
        a: mk('a', 'dup4'), b: mk('b', 'dup2'), c: mk('c', 'dup 3'),
      };
      await configureTestBed(makeStubEndpointsService(false, eps), {});
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      for (const mode of ['all', 'connected'] as const) {
        component.setShowMode(mode);
        expect(component.endpoints().map(ep => ep.name)).toEqual(['dup2', 'dup 3', 'dup4']);
      }
    });

    it('connected mode still only shows connected endpoints', async () => {
      await configureTestBed(makeStubEndpointsService(false, { ep1: downCf }), starredGroup(false));
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      component.setShowMode('connected');
      expect(component.endpoints()).toEqual([]);
    });

    it('all mode shows every endpoint regardless of state or stars', async () => {
      await configureTestBed(makeStubEndpointsService(false, { ep1: downCf }), {});
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      component.setShowMode('all');
      expect(component.endpoints().map(ep => ep.guid)).toEqual(['ep1']);
    });
  });

  // The header controls live in content projected into <app-page-header>, which
  // renders through a CDK portal attached to TabNavService — so none of it is in
  // the fixture's own DOM. Instantiate the header template directly to get at
  // the projected markup.
  describe('header controls', () => {
    async function renderHeader(): Promise<{ root: HTMLElement, view: EmbeddedViewRef<unknown> }> {
      await configureTestBed(makeStubEndpointsService(false));
      fixture = TestBed.createComponent(HomePageComponent);
      component = fixture.componentInstance;
      await fixture.whenStable();

      const headerDe = fixture.debugElement.query(By.directive(PageHeaderComponent));
      const header = headerDe.componentInstance as PageHeaderComponent;
      const view = headerDe.injector.get(ViewContainerRef).createEmbeddedView(header.pageHeaderTmpl());
      view.detectChanges();

      const root = view.rootNodes.find((n: Node) => n instanceof HTMLElement) as HTMLElement;
      return { root, view };
    }

    const filterGroup = (root: HTMLElement) => root.querySelector('[aria-label="Which endpoints to show"]')!;

    it('the endpoint filter group holds only the show-mode buttons', async () => {
      const { root } = await renderHeader();
      expect([...filterGroup(root).querySelectorAll('button')].map(b => b.textContent!.trim()))
        .toEqual(['Favorites', 'Connected', 'All']);
    });

    it('the sort toggle sits outside the endpoint filter group', async () => {
      const { root } = await renderHeader();
      const sort = root.querySelector('button[aria-label^="Sorted by endpoint name"]');
      expect(sort).toBeTruthy();
      expect(filterGroup(root).contains(sort)).toBe(false);
    });

    it('the card layout trigger is named and reports its open state', async () => {
      const { root, view } = await renderHeader();
      const trigger = root.querySelector('.dropdown > button') as HTMLButtonElement;
      expect(trigger.getAttribute('aria-label')).toBe('Card layout');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');

      // The trigger is projected content, so its bindings are checked with the
      // home component's view rather than the header's embedded one.
      trigger.click();
      await fixture.whenStable();
      view.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
    });

    it('Escape closes the card layout menu and returns focus to its trigger', async () => {
      const { root } = await renderHeader();
      const trigger = root.querySelector('.dropdown > button') as HTMLButtonElement;
      trigger.click();
      expect(component.layoutMenuOpen()).toBe(true);

      const option = root.querySelector('.layout-dropdown__option') as HTMLButtonElement;
      option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      expect(component.layoutMenuOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger);

      trigger.click();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(component.layoutMenuOpen()).toBe(false);
    });

    // The menu closes with the option that has the focus in it (WCAG 2.4.3).
    it('choosing a card layout returns focus to the trigger', async () => {
      const { root } = await renderHeader();
      const trigger = root.querySelector('.dropdown > button') as HTMLButtonElement;
      trigger.click();
      const option = root.querySelectorAll<HTMLButtonElement>('.layout-dropdown__option')[1];
      option.focus();
      option.click();

      expect(component.layoutMenuOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger);
    });

    it('a click outside closes the card layout menu; one on its panel does not', async () => {
      const { root } = await renderHeader();
      const trigger = root.querySelector('.dropdown > button') as HTMLButtonElement;
      trigger.click();

      (root.querySelector('.layout-dropdown__panel') as HTMLElement).click();
      expect(component.layoutMenuOpen()).toBe(true);

      document.body.click();
      expect(component.layoutMenuOpen()).toBe(false);
    });

    // The tick is only faded to opacity-0 for unselected layouts, so without
    // aria-hidden its "done" ligature lands in every option's accessible name.
    it('layout options keep the tick glyph out of their accessible name', async () => {
      const { root } = await renderHeader();
      const options = [...root.querySelectorAll('.layout-dropdown__option')];
      expect(options.length).toBe(component.layouts.length);
      options.forEach(o => expect(o.querySelector('.material-icons')!.getAttribute('aria-hidden')).toBe('true'));
      expect(options.filter(o => o.getAttribute('aria-current') === 'true')).toHaveLength(1);
    });
  });
});

// Each endpoint card is one keyboard group with an end-of-card choice
// (rules 4 and 5 of the keyboard access plan). The real card needs each
// endpoint type's data services, so a stand-in with one link renders here.
@Component({
  selector: 'app-home-page-endpoint-card',
  template: '<a href="/ep">{{ endpoint()?.name }}</a>',
})
class StubEndpointCardComponent {
  readonly layout = input<unknown>();
  readonly endpoint = input<EndpointModel>();
}

describe('HomePageComponent end-of-card choice', () => {
  const cf = (guid: string, name: string) => ({ guid, name, cnsi_type: 'cf', connectionStatus: 'connected' }) as EndpointModel;

  async function render(endpoints: EndpointModel[]): Promise<HTMLElement[]> {
    (entityCatalog as any).clear();
    generateStratosEntities().forEach(entity => entityCatalog.register(entity));
    TestBed.overrideComponent(HomePageComponent, {
      remove: { imports: [HomePageEndpointCardComponent] },
      add: { imports: [StubEndpointCardComponent] },
    });
    await TestBed.configureTestingModule({
      imports: [RouterTestingModule, NoopAnimationsModule, createBasicStoreModule(), HomePageComponent],
      providers: [
        TabNavService,
        CurrentUserPermissionsService,
        ...STORE_TEST_PROVIDERS,
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: EndpointsService, useValue: makeStubEndpointsService(false, Object.fromEntries(endpoints.map(ep => [ep.guid, ep]))) },
      ],
    }).compileComponents();
    EntityCatalogHelpers.SetEntityCatalogHelper(TestBed.inject(EntityCatalogHelper));
    const fixture = TestBed.createComponent(HomePageComponent);
    fixture.componentInstance.setShowMode('all');
    await fixture.whenStable();
    document.body.appendChild(fixture.nativeElement);
    return [...fixture.nativeElement.querySelectorAll('[data-row-group]')] as HTMLElement[];
  }

  const labels = (card: HTMLElement) => [...card.querySelectorAll('app-group-choice button')].map(b => b.textContent!.trim());

  it('offers the next card, and the last card wraps to the first', async () => {
    const cards = await render([cf('a', 'cf-a'), cf('b', 'cf-b'), cf('c', 'cf-c')]);
    expect(cards).toHaveLength(3);
    expect(labels(cards[0])).toEqual(['Next card: cf-b', 'Back to top of this card']);
    expect(labels(cards[2])).toEqual(['Next card: cf-a', 'Back to top of this card']);
  });

  it('moves focus to the next card\'s first control or back to this one\'s', async () => {
    const cards = await render([cf('a', 'cf-a'), cf('b', 'cf-b')]);
    const [next, top] = [...cards[1].querySelectorAll<HTMLButtonElement>('app-group-choice button')];
    next.click();
    expect(document.activeElement).toBe(cards[0].querySelector('a'));
    top.click();
    expect(document.activeElement).toBe(cards[1].querySelector('a'));
  });

  it('offers no choice with one card', async () => {
    const cards = await render([cf('a', 'cf-a')]);
    expect(cards).toHaveLength(1);
    expect(cards[0].querySelector('app-group-choice')).toBeNull();
  });
});
