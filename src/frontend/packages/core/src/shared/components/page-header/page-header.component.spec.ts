import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EmbeddedViewRef, provideZonelessChangeDetection, signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ActivatedRoute, Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { CommonModule } from '@angular/common';

import { AuthDataService, RecentlyVisitedDataService, UserProfileInfo } from '@stratosui/store';
import { CoreTestingModule } from '@test-framework';
import { DashboardDataService } from '../../../core/dashboard-data.service';
import { EndpointsService } from '../../../core/endpoints.service';
import { CurrentUserPermissionsService } from '../../../core/permissions/current-user-permissions.service';
import { StratosCurrentUserPermissions } from '../../../core/permissions/stratos-user-permissions.checker';
import { TabNavService } from '../../../tab-nav.service';
import { UserProfileService } from '../../../core/user-profile.service';
import { GlobalEventService } from '../../global-events.service';
import { TailwindSnackBarService } from '../../services/tailwind-snackbar.service';
import { environment } from '../../../environments/environment';
import { PageHeaderComponent } from './page-header.component';
import { BREADCRUMB_LEAD } from './page-header.types';
import { ShowPageHeaderComponent } from './show-page-header/show-page-header.component';
import { PageHistoryService, VisitedPage } from '../../../core/page-history.service';
import { Location } from '@angular/common';

describe('PageHeaderComponent', () => {
  let component: PageHeaderComponent;
  let fixture: ComponentFixture<PageHeaderComponent>;
  const URL_KEY = 'key';
  const queryParams: Record<string, string> = {};
  const pageHistory = {
    previous: signal<VisitedPage | null>(null),
    current: signal<VisitedPage | null>(null),
    returnPage: signal<VisitedPage | null>(null),
    close: vi.fn(),
  };
  const configure = (extraProviders: unknown[] = []) => {
    TestBed.resetTestingModule();
    return TestBed.configureTestingModule({
      providers: [
        ...extraProviders as never[],
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParams,
              data: {}
            }
          }
        },
        TabNavService,
        CurrentUserPermissionsService,
        EndpointsService,
        { provide: PageHistoryService, useValue: pageHistory },
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
      imports: [
        CoreTestingModule,
        CommonModule,
        RouterTestingModule,
        PageHeaderComponent,
      ]
    }).compileComponents();
  };
  beforeEach(async () => {
    pageHistory.previous.set(null);
    pageHistory.current.set(null);
    pageHistory.returnPage.set(null);
    pageHistory.close.mockReset();
    queryParams.breadcrumbs = URL_KEY;
    await configure();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(PageHeaderComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  // The header renders through a portal, in the page that shows it.
  describe('menus in the shown header', () => {
    let shown: ComponentFixture<ShowPageHeaderComponent>;
    const el = (selector: string) => (shown.nativeElement as HTMLElement).querySelector<HTMLElement>(selector);

    beforeEach(async () => {
      shown = TestBed.createComponent(ShowPageHeaderComponent);
      await shown.whenStable();
    });

    it('opens the user menu on click and closes it on Escape', async () => {
      expect(el('#userMenuPanel')).toBeNull();

      el('#userMenu')!.click();
      await shown.whenStable();
      expect(el('#userMenuPanel')).not.toBeNull();
      expect(el('#userMenu')!.getAttribute('aria-expanded')).toBe('true');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await shown.whenStable();
      expect(el('#userMenuPanel')).toBeNull();
      expect(el('#userMenu')!.getAttribute('aria-expanded')).toBe('false');
    });

    // Back returns to the page before this one, like the browser's Back.
    it('offers Back while there is an earlier page, named for it', async () => {
      expect(el('.page-header-back')).toBeNull();
      pageHistory.previous.set({ url: '/applications', title: 'Applications' });
      await shown.whenStable();
      const backButton = el('.page-header-back')!;
      expect(backButton.tagName).toBe('BUTTON');
      expect(backButton.getAttribute('aria-label')).toBe('Back to Applications');
      const goBack = vi.spyOn(TestBed.inject(Location), 'back').mockImplementation(() => undefined);
      backButton.click();
      expect(goBack).toHaveBeenCalled();
    });

    // About, Profile, API Keys and Notifications work like a dialog over the
    // page the user was on: Close returns there.
    it('closes a header page back to the page the user was on', async () => {
      expect(el('.page-header-close')).toBeNull();
      pageHistory.current.set({ url: '/about', title: 'About' });
      pageHistory.returnPage.set({ url: '/cloud-foundry/cf1/summary?x=1', title: 'Summary - norm-lab' });
      await shown.whenStable();
      const close = el('.page-header-close')!;
      expect(close.getAttribute('href')).toBe('/cloud-foundry/cf1/summary?x=1');
      expect(close.getAttribute('aria-label')).toBe('Close, back to Summary - norm-lab');
      // As a dialog closes: back in the tab, not a new page on top.
      close.click();
      expect(pageHistory.close).toHaveBeenCalledTimes(1);
      // A new tab or window opens the page from its address instead.
      const newTab = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
      close.dispatchEvent(newTab);
      expect(pageHistory.close).toHaveBeenCalledTimes(1);
      expect(newTab.defaultPrevented).toBe(false);
    });

    it('closes a header page to Home when there is no page to return to', async () => {
      pageHistory.current.set({ url: '/user-profile', title: 'User Profile' });
      await shown.whenStable();
      expect(el('.page-header-close')!.getAttribute('href')).toBe('/home');
    });

    // The header pages also lead back through their first breadcrumb.
    it('leads a header page back through its first breadcrumb', async () => {
      pageHistory.current.set({ url: '/about/diagnostics', title: 'Diagnostics' });
      pageHistory.returnPage.set({ url: '/cloud-foundry/cf1/summary?x=1', title: 'Summary - norm-lab' });
      fixture.componentRef.setInput('breadcrumbs', [{ breadcrumbs: [{ value: 'About', routerLink: '/about' }] }]);
      await shown.whenStable();
      const crumbs = [...shown.nativeElement.querySelectorAll('.breadcrumbs a')] as HTMLAnchorElement[];
      expect(crumbs.map(a => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([
        ['Summary - norm-lab', '/cloud-foundry/cf1/summary?x=1'],
        ['About', '/about'],
      ]);
      crumbs[0].click();
      expect(pageHistory.close).toHaveBeenCalledTimes(1);
    });

    // Diagnostics, opened from About, closes back to About: its own first
    // breadcrumb is that page, so it becomes the return crumb, not a second
    // About.
    it('makes a trail that starts at the return page lead back once', async () => {
      pageHistory.current.set({ url: '/about/diagnostics', title: 'Diagnostics' });
      pageHistory.returnPage.set({ url: '/about', title: 'About' });
      fixture.componentRef.setInput('breadcrumbs', [{ breadcrumbs: [{ value: 'About', routerLink: '/about' }] }]);
      await shown.whenStable();
      const crumbs = [...shown.nativeElement.querySelectorAll('.breadcrumbs a')] as HTMLAnchorElement[];
      expect(crumbs.map(a => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([['About', '/about']]);
      crumbs[0].click();
      expect(pageHistory.close).toHaveBeenCalledTimes(1);
    });

    it('has no Close outside the header pages', async () => {
      pageHistory.current.set({ url: '/applications', title: 'Applications' });
      pageHistory.returnPage.set({ url: '/home', title: 'Home' });
      await shown.whenStable();
      expect(el('.page-header-close')).toBeNull();
    });

    it('opens the token menu on click and closes it on Escape', async () => {
      el('#tokenMenu')!.click();
      await shown.whenStable();
      expect(el('#tokenMenuPanel')).not.toBeNull();

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await shown.whenStable();
      expect(el('#tokenMenuPanel')).toBeNull();
    });

    // The chosen button leaves the page with the panel; focus must not fall to the body.
    it('returns focus to the token menu button after a token is chosen', async () => {
      el('#tokenMenu')!.click();
      await shown.whenStable();
      const copy = Array.from(el('#tokenMenuPanel')!.querySelectorAll('button'))
        .find(b => b.textContent?.trim() === 'Copy Auth Token')!;
      copy.focus();
      copy.click();
      await shown.whenStable();
      expect(el('#tokenMenuPanel')).toBeNull();
      expect(document.activeElement).toBe(el('#tokenMenu'));
    });

    describe.each([
      { name: 'About', url: '/about' },
      { name: 'Profile', url: '/user-profile' },
      { name: 'API Keys', url: '/api-keys' },
    ])('$name in the user menu', ({ name, url }) => {
      const choose = async () => {
        el('#userMenu')!.click();
        await shown.whenStable();
        const link = Array.from(el('#userMenuPanel')!.querySelectorAll('a'))
          .find(a => a.textContent?.trim() === name)!;
        link.focus();
        link.click();
        await shown.whenStable();
        expect(el('#userMenuPanel')).toBeNull();
      };

      beforeEach(() => {
        component.canAPIKeys = signal(true);
        TestBed.inject(Router).resetConfig([{ path: '**', children: [] }]);
      });

      // No new page opens to take the focus, and the link leaves with the panel.
      it.each(['', '?from=home'])('returns focus to the menu button on its own page (query "%s")', async query => {
        await TestBed.inject(Router).navigateByUrl(url + query);
        await choose();
        expect(document.activeElement).toBe(el('#userMenu'));
      });

      // A new page starts at its header, unless a control already has the focus.
      it('leaves the focus to the new page from another page', async () => {
        await TestBed.inject(Router).navigateByUrl('/applications');
        await choose();
        expect(TestBed.inject(Router).url).toBe(url);
        expect(document.activeElement).not.toBe(el('#userMenu'));
      });
    });

    it('opens one menu at a time', async () => {
      el('#userMenu')!.click();
      await shown.whenStable();
      el('#tokenMenu')!.click();
      await shown.whenStable();

      expect(el('#tokenMenuPanel')).not.toBeNull();
      expect(el('#userMenuPanel')).toBeNull();
    });

    // A click outside the open panel closes it, as it does the Home page's
    // card layout menu; focus stays where the click put it.
    describe.each([
      { name: 'user menu', buttonId: 'userMenu' },
      { name: 'token menu', buttonId: 'tokenMenu' },
      { name: 'history menu', buttonId: 'historyMenu' },
    ])('a click while the $name is open', ({ buttonId }) => {
      const panel = () => el(`#${buttonId}Panel`);
      let outside: HTMLButtonElement;

      beforeEach(async () => {
        outside = document.createElement('button');
        document.body.appendChild(outside);
        el(`#${buttonId}`)!.click();
        await shown.whenStable();
        expect(panel()).not.toBeNull();
      });

      afterEach(() => outside.remove());

      it('closes it from outside, and leaves the focus there', async () => {
        outside.focus();
        outside.click();
        await shown.whenStable();
        expect(panel()).toBeNull();
        expect(el(`#${buttonId}`)!.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(outside);
      });

      // List rows, card menus and the header's own favorite star do this.
      it('closes it when the clicked control stops its click', async () => {
        outside.addEventListener('click', event => event.stopPropagation());
        outside.click();
        await shown.whenStable();
        expect(panel()).toBeNull();
      });

      it('keeps it open from inside', async () => {
        panel()!.querySelector('h2, .page-header-username')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await shown.whenStable();
        expect(panel()).not.toBeNull();
      });

      const mouse = (type: string, target: Element) =>
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }));

      // Selecting text can end outside the panel; the browser then sends the
      // click to the element around both.
      it('keeps it open when the press began inside, for that click only', async () => {
        mouse('mousedown', panel()!.firstElementChild!);
        mouse('click', document.body);
        await shown.whenStable();
        expect(panel()).not.toBeNull();

        mouse('click', document.body);
        await shown.whenStable();
        expect(panel()).toBeNull();
      });

      // A press let go outside the window has no click of its own.
      it.each([
        { title: 'a mouse click', act: () => { mouse('mousedown', outside); mouse('click', outside); } },
        { title: 'a keyboard click', act: () => outside.click() },
      ])('closes it on $title after a press inside that had no click', async ({ act }) => {
        mouse('mousedown', panel()!.firstElementChild!);
        act();
        await shown.whenStable();
        expect(panel()).toBeNull();
      });

      it('closes it from its own button, and the next click opens it again', async () => {
        (el(`#${buttonId}`)!.firstElementChild as HTMLElement).click();
        await shown.whenStable();
        expect(panel()).toBeNull();
        (el(`#${buttonId}`)!.firstElementChild as HTMLElement).click();
        await shown.whenStable();
        expect(panel()).not.toBeNull();
      });

      it('opens another menu in its place', async () => {
        const other = buttonId === 'userMenu' ? 'historyMenu' : 'userMenu';
        el(`#${other}`)!.click();
        await shown.whenStable();
        expect(panel()).toBeNull();
        expect(el(`#${other}Panel`)).not.toBeNull();
      });
    });

    // The header is on every page: it listens only while a panel is open, and
    // takes its listener along when it goes.
    it('listens for outside clicks only while a panel is open', async () => {
      const listening = new Set<unknown>();
      const added = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener) => {
        if (type === 'click' || type === 'mousedown') { listening.add(listener); }
      });
      const removed = vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener) => {
        if (type === 'click' || type === 'mousedown') { listening.delete(listener); }
      });
      try {
        el('#userMenu')!.click();
        await shown.whenStable();
        expect(listening.size).toBe(2);

        el('#userMenu')!.click();
        await shown.whenStable();
        expect(listening.size).toBe(0);

        el('#userMenu')!.click();
        await shown.whenStable();
        expect(listening.size).toBe(2);
        fixture.destroy();
        expect(listening.size).toBe(0);
      } finally {
        added.mockRestore();
        removed.mockRestore();
      }
    });
  });

  // The avatar shows a Gravatar only while the dashboard allows it.
  it('follows the dashboard gravatar setting', () => {
    TestBed.inject(DashboardDataService).setGravatarEnabled(false);
    expect(component.allowGravatar()).toBe(false);
    TestBed.inject(DashboardDataService).setGravatarEnabled(true);
    expect(component.allowGravatar()).toBe(true);
  });

  // API Keys and Sign Out in the user menu follow their permissions.
  it('gates API Keys and Sign Out on their permissions', async () => {
    const apiKeys = signal(false);
    const noLogout = signal(true);
    vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockImplementation(
      (action: unknown) => action === StratosCurrentUserPermissions.API_KEYS ? apiKeys : noLogout);
    const header = TestBed.createComponent(PageHeaderComponent);
    await header.whenStable();
    expect(header.componentInstance.canAPIKeys()).toBe(false);
    expect(header.componentInstance.canLogout()).toBe(false);

    apiKeys.set(true);
    noLogout.set(false);
    expect(header.componentInstance.canAPIKeys()).toBe(true);
    expect(header.componentInstance.canLogout()).toBe(true);
  });

  // The user menu shows the profile; a header without the menu fetches none.
  it('loads the user profile only while the user menu shows', async () => {
    const load = vi.spyOn(TestBed.inject(UserProfileService), 'loadUserProfile');
    const hidden = TestBed.createComponent(PageHeaderComponent);
    hidden.componentRef.setInput('hideMenu', true);
    await hidden.whenStable();
    expect(load).not.toHaveBeenCalled();

    hidden.componentRef.setInput('hideMenu', false);
    await hidden.whenStable();
    expect(load).toHaveBeenCalled();
  });

  it('shows the menu toggle only on a mobile viewport', async () => {
    // The header renders through a portal; instantiate its template directly.
    const view = component.pageHeaderTmpl().createEmbeddedView({});
    const host = document.createElement('div');
    view.detectChanges();
    view.rootNodes.forEach((node: Node) => host.appendChild(node));
    expect(host.querySelector('.page-header-nav-toggle-wrapper')).toBeNull();

    TestBed.inject(DashboardDataService).enableMobileNav();
    await fixture.whenStable();
    view.detectChanges();
    expect(host.querySelector('.page-header-nav-toggle-wrapper')).not.toBeNull();
    view.destroy();
  });

  // WCAG 4.1.2: the menu toggle states whether the drawer it opens is open.
  it('says whether the navigation drawer is open', async () => {
    const data = TestBed.inject(DashboardDataService);
    data.enableMobileNav();
    await fixture.whenStable();
    const view = component.pageHeaderTmpl().createEmbeddedView({});
    const host = document.createElement('div');
    view.detectChanges();
    view.rootNodes.forEach((node: Node) => host.appendChild(node));
    const toggle = (): HTMLElement => host.querySelector('[aria-label="Toggle menu"]')!;
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-controls')).toBe('main-nav-drawer');

    data.toggleSideNav();
    await fixture.whenStable();
    view.detectChanges();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    view.destroy();
  });

  // The page header holds the site's own controls (menu, favorites, help,
  // user menu), as a banner does: it is the page's header landmark, so a
  // screen reader user can jump to it (WCAG 1.3.6).
  it('draws the header as a header landmark', () => {
    const view = component.pageHeaderTmpl().createEmbeddedView({});
    const host = document.createElement('div');
    view.detectChanges();
    view.rootNodes.forEach((node: Node) => host.appendChild(node));
    expect(host.querySelector('.page-header')?.tagName).toBe('HEADER');
    view.destroy();
  });

  it('has no breadcrumbs element while none are bound', () => {
    expect(component.breadcrumbDefinitions()).toBeNull();
  });

  it('should have 3 breadcrumbs', () => {
    fixture.componentRef.setInput('breadcrumbs', [
      {
        breadcrumbs: [
          {
            value: 'test'
          },
          {
            value: 'test2'
          },
          {
            value: 'test3'
          }
        ]
      },
      {
        key: 'fake',
        breadcrumbs: [
          {
            value: 'keyed'
          }
        ]
      }
    ]);
    expect(component.breadcrumbDefinitions()?.length).toEqual(3);
  });

  it('should have 2 breadcrumb', () => {
    fixture.componentRef.setInput('breadcrumbs', [
      {
        breadcrumbs: [
          {
            value: 'test'
          },
          {
            value: 'test2'
          },
          {
            value: 'test3'
          }
        ]
      },
      {
        key: URL_KEY,
        breadcrumbs: [
          {
            value: 'keyed'
          },
          {
            value: 'keyed123'
          }
        ]
      }
    ]);
    expect(component.breadcrumbDefinitions()?.length).toEqual(2);
  });

  // A Home shortcut opens a page deep in a section; ?breadcrumbs=home leads
  // back to Home, whether or not the page has a trail of its own.
  it('leads back to Home on a page opened from a Home shortcut', () => {
    queryParams.breadcrumbs = 'home';
    const fromHome = TestBed.createComponent(PageHeaderComponent);
    expect(fromHome.componentInstance.breadcrumbDefinitions()).toEqual([{ value: 'Home', routerLink: '/home' }]);
    fromHome.componentRef.setInput('breadcrumbs', [{ breadcrumbs: [{ value: 'Cloud Foundry', routerLink: '/cloud-foundry' }] }]);
    expect(fromHome.componentInstance.breadcrumbDefinitions()).toEqual([{ value: 'Home', routerLink: '/home' }]);
  });

  // A package can put a breadcrumb in front of a trail, chosen by the
  // trail's first link: inner Cloud Foundry pages lead to the endpoint list.
  it('puts the lead breadcrumb its package gives in front of the trail', async () => {
    queryParams.breadcrumbs = '';
    const lead = (link: string) => link.startsWith('/inner/') ? { value: 'List', routerLink: '/inner' } : null;
    await configure([{ provide: BREADCRUMB_LEAD, useValue: lead }]);
    const page = TestBed.createComponent(PageHeaderComponent);
    page.componentRef.setInput('breadcrumbs', [{ breadcrumbs: [{ value: 'item', routerLink: '/inner/1' }] }]);
    expect(page.componentInstance.breadcrumbDefinitions()).toEqual([
      { value: 'List', routerLink: '/inner' },
      { value: 'item', routerLink: '/inner/1' },
    ]);
    page.componentRef.setInput('breadcrumbs', [{ breadcrumbs: [{ value: 'other', routerLink: '/other' }] }]);
    expect(page.componentInstance.breadcrumbDefinitions()).toEqual([{ value: 'other', routerLink: '/other' }]);
  });

  it('publishes its tabs, with resolved links, and their header to the side navigation', async () => {
    fixture.componentRef.setInput('tabs', [
      { link: '/applications/summary', label: 'Summary' },
      { link: '-', label: 'Section' },
    ]);
    fixture.componentRef.setInput('tabsHeader', 'Application');
    await fixture.whenStable();

    const tabNav = TestBed.inject(TabNavService);
    expect(tabNav.tabNavs()?.map(tab => tab.link)).toEqual(['/applications/summary', TabNavService.TabsNoLinkValue]);
    expect(tabNav.tabHeader()).toBe('Application');
  });

  it('hides the history when told to, and always in the logout-only menu', () => {
    expect(component.historyVisible()).toBe(true);

    fixture.componentRef.setInput('showHistory', false);
    expect(component.historyVisible()).toBe(false);

    fixture.componentRef.setInput('showHistory', true);
    fixture.componentRef.setInput('logoutOnly', true);
    expect(component.historyVisible()).toBe(false);
  });

  describe('favorite', () => {
    const favorite = (guid: string, canFavorite = true) => ({
      guid,
      entityId: guid,
      entityType: 'application',
      endpointType: 'cf',
      endpointId: 'endpoint',
      metadata: { name: `name of ${guid}` },
      canFavorite: () => canFavorite,
      getLink: () => `/applications/${guid}`,
      getPrettyTypeName: () => 'Application',
    });
    let add: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      add = vi.spyOn(TestBed.inject(RecentlyVisitedDataService), 'add').mockImplementation(() => undefined);
    });

    afterEach(() => vi.restoreAllMocks());

    it('shows the star for a favorite and records it as recently visited', async () => {
      fixture.componentRef.setInput('favorite', favorite('a'));
      await fixture.whenStable();

      expect(component.shownFavorite()?.guid).toBe('a');
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith(expect.objectContaining({
        guid: 'a', entityId: 'a', name: 'name of a', routerLink: '/applications/a', prettyType: 'Application',
      }));
    });

    it('keeps the favorite it shows when the same entity, or none, is bound again', async () => {
      const first = favorite('a');
      fixture.componentRef.setInput('favorite', first);
      await fixture.whenStable();

      fixture.componentRef.setInput('favorite', favorite('a'));
      await fixture.whenStable();
      fixture.componentRef.setInput('favorite', null);
      await fixture.whenStable();

      expect(component.shownFavorite()).toBe(first);
      expect(add).toHaveBeenCalledTimes(1);
    });

    it('ignores a favorite that cannot be favorited', async () => {
      fixture.componentRef.setInput('favorite', favorite('a', false));
      await fixture.whenStable();

      expect(component.shownFavorite()).toBeUndefined();
      expect(add).not.toHaveBeenCalled();
    });
  });

  describe('copyToken (UAA token menu)', () => {
    let httpMock: HttpTestingController;
    let writeTextMock: ReturnType<typeof vi.fn>;
    let snackSpy: ReturnType<typeof vi.spyOn>;
    const tokenUrl = `/api/${environment.proxyAPIVersion}/auth/token`;

    beforeEach(() => {
      httpMock = TestBed.inject(HttpTestingController);

      writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        writable: true,
        configurable: true,
      });

      const snack = TestBed.inject(TailwindSnackBarService);
      snackSpy = vi.spyOn(snack, 'show');
    });

    afterEach(() => {
      // Absorb any pending company-config request from StratosBrandingService before verify
      httpMock.match('/assets/company-config.json');
      httpMock.verify();
      vi.restoreAllMocks();
    });

    it('toggleTokenMenu flips isTokenMenuOpen and closes the other menus', () => {
      component.isHistoryMenuOpen.set(true);
      component.isUserMenuOpen.set(true);
      component.toggleTokenMenu();

      expect(component.isTokenMenuOpen()).toBe(true);
      expect(component.isHistoryMenuOpen()).toBe(false);
      expect(component.isUserMenuOpen()).toBe(false);

      component.closeTokenMenu();
      expect(component.isTokenMenuOpen()).toBe(false);
    });

    it('copyToken copies the auth token value and shows a success snackbar', async () => {
      component.toggleTokenMenu();

      const promise = component.copyToken(component.authToken$, 'Auth token');
      const req = httpMock.expectOne(tokenUrl);
      expect(req.request.method).toBe('GET');
      req.flush({
        status: 'ok',
        error: '',
        data: { auth_token: 'auth-123', refresh_token: 'refresh-456', token_expiry: 1700000000 },
      });
      await promise;

      expect(writeTextMock).toHaveBeenCalledWith('auth-123');
      expect(snackSpy).toHaveBeenCalledWith('Auth token copied to clipboard', 'Close');
    });

    it('copyToken copies the refresh token value and shows a success snackbar', async () => {
      component.toggleTokenMenu();

      const promise = component.copyToken(component.refreshToken$, 'Refresh token');
      httpMock.expectOne(tokenUrl).flush({
        status: 'ok',
        error: '',
        data: { auth_token: 'auth-123', refresh_token: 'refresh-456', token_expiry: 1700000000 },
      });
      await promise;

      expect(writeTextMock).toHaveBeenCalledWith('refresh-456');
      expect(snackSpy).toHaveBeenCalledWith('Refresh token copied to clipboard', 'Close');
    });

    it('copyToken shows a "no value" snackbar when the token is empty', async () => {
      component.toggleTokenMenu();

      const promise = component.copyToken(component.authToken$, 'Auth token');
      httpMock.expectOne(tokenUrl).flush({
        status: 'error',
        error: 'no session',
        data: null,
      });
      await promise;

      expect(writeTextMock).not.toHaveBeenCalled();
      expect(snackSpy).toHaveBeenCalledWith('No Auth token available', 'Close');
    });

    it('copyToken shows a failure snackbar when the clipboard write rejects', async () => {
      writeTextMock.mockRejectedValueOnce(new Error('denied'));
      component.toggleTokenMenu();

      const promise = component.copyToken(component.authToken$, 'Auth token');
      httpMock.expectOne(tokenUrl).flush({
        status: 'ok',
        error: '',
        data: { auth_token: 'auth-123', refresh_token: 'refresh-456', token_expiry: 1700000000 },
      });
      await promise;

      expect(writeTextMock).toHaveBeenCalledWith('auth-123');
      expect(snackSpy).toHaveBeenCalledWith('Failed to copy Auth token', 'Close');
    });
  });

  // The user menu is a disclosure (#4170, WCAG 4.1.2): a named button that
  // says whether its panel is open, and Escape closes the panel.
  describe('user menu', () => {
    let host: HTMLElement;
    let view: EmbeddedViewRef<unknown>;

    const button = () => host.querySelector('#userMenu') as HTMLButtonElement;
    const panel = () => host.querySelector('#userMenuPanel');

    beforeEach(() => {
      // The header renders through a portal; instantiate its template directly.
      view = component.pageHeaderTmpl().createEmbeddedView({});
      view.detectChanges();
      host = document.createElement('div');
      view.rootNodes.forEach((node: Node) => host.appendChild(node));
      document.body.appendChild(host);
    });

    afterEach(() => {
      view.destroy();
      host.remove();
      TestBed.inject(HttpTestingController).match(() => true);
    });

    it('is a named button that reports its closed panel', () => {
      expect(button().getAttribute('aria-label')).toBe('User menu');
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(button().getAttribute('aria-controls')).toBe('userMenuPanel');
      expect(panel()).toBeNull();
    });

    // The avatar shows the initials as text, so a speech input user may say
    // them: the name starts with them (WCAG 2.5.3).
    const loadProfile = async (profile: Partial<UserProfileInfo>) => {
      // The header asks for the profile; it is read once the session has a user.
      (TestBed.inject(AuthDataService) as any)._auth.update((a: object) => ({ ...a, sessionData: { user: { guid: 'u1' } } }));
      TestBed.tick();
      TestBed.inject(HttpTestingController).expectOne(r => r.url.endsWith('/users/u1')).flush({ id: 'u1', userName: 'nabram', ...profile });
      await fixture.whenStable();
      view.detectChanges();
    };

    it('starts its name with the initials the avatar shows', async () => {
      await loadProfile({ name: { givenName: 'Norman', familyName: 'Abramovitz' } } as Partial<UserProfileInfo>);
      expect(button().getAttribute('aria-label')).toBe('NA, user menu');
    });

    // UAA gives a user made without a given or family name an empty name.
    it.each([
      { title: 'no name', profile: {} },
      { title: 'an empty name', profile: { name: {} } },
    ])('keeps "User menu", and shows the user name, for a user with $title', async ({ profile }) => {
      await loadProfile(profile as Partial<UserProfileInfo>);
      expect(button().getAttribute('aria-label')).toBe('User menu');
      expect(component.username()).toBe('nabram');
    });

    it.each([
      { name: { givenName: 'Norman' }, shown: 'Norman' },
      { name: { familyName: 'Abramovitz' }, shown: 'Abramovitz' },
      { name: { givenName: 'Norman', familyName: 'Abramovitz' }, shown: 'Norman Abramovitz' },
    ])('shows $shown for the names the user has', async ({ name, shown }) => {
      await loadProfile({ name } as Partial<UserProfileInfo>);
      expect(component.username()).toBe(shown);
    });

    it('reports the panel open once toggled', () => {
      button().click();
      view.detectChanges();
      expect(button().getAttribute('aria-expanded')).toBe('true');
      expect(panel()).toBeTruthy();
    });

    it('closes the panel on Escape and puts focus back on the button', () => {
      button().click();
      view.detectChanges();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      view.detectChanges();
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(button());
    });

    // Items that go to a route are links, not buttons (a11y spec §3).
    it('offers About, Profile and API Keys as links', () => {
      button().click();
      view.detectChanges();
      const links = Array.from(panel()!.querySelectorAll('a[href]')).map(a => a.textContent?.trim());
      expect(links).toEqual(['About', 'Profile']);
      expect(panel()!.querySelectorAll('button[routerlink]').length).toBe(0);
    });
  });

  // The token and history panels follow the user menu's disclosure pattern.
  describe.each([
    { name: 'token menu', buttonId: 'tokenMenu', panelId: 'tokenMenuPanel', label: 'Copy UAA tokens' },
    { name: 'history menu', buttonId: 'historyMenu', panelId: 'historyMenuPanel', label: 'Recent activity' },
  ])('$name', ({ buttonId, panelId, label }) => {
    let host: HTMLElement;
    let view: EmbeddedViewRef<unknown>;

    const button = () => host.querySelector(`#${buttonId}`) as HTMLButtonElement;
    const panel = () => host.querySelector(`#${panelId}`);

    beforeEach(() => {
      view = component.pageHeaderTmpl().createEmbeddedView({});
      view.detectChanges();
      host = document.createElement('div');
      view.rootNodes.forEach((node: Node) => host.appendChild(node));
      document.body.appendChild(host);
    });

    afterEach(() => {
      view.destroy();
      host.remove();
      TestBed.inject(HttpTestingController).match(() => true);
    });

    it('is a named button that reports its panel open or closed', () => {
      expect(button().getAttribute('aria-label')).toBe(label);
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(button().getAttribute('aria-controls')).toBe(panelId);
      expect(panel()).toBeNull();

      button().click();
      view.detectChanges();
      expect(button().getAttribute('aria-expanded')).toBe('true');
      expect(panel()).toBeTruthy();
    });

    it('closes the panel on Escape and puts focus back on the button', () => {
      button().click();
      view.detectChanges();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      view.detectChanges();
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(button());
    });
  });

  // Notifications goes to a route, so it is a link, and its name carries the
  // unread count that sighted users see on the badge (a11y spec §3).
  describe('notifications', () => {
    let host: HTMLElement;
    let view: EmbeddedViewRef<unknown>;

    beforeEach(() => {
      const events = TestBed.inject(GlobalEventService);
      ['a', 'b', 'c'].forEach(key => events.setStaticEvent(key, { key, message: key, link: '' }));
      events.updateEventReadState(events.events()[1], true);
      view = component.pageHeaderTmpl().createEmbeddedView({});
      view.detectChanges();
      host = document.createElement('div');
      view.rootNodes.forEach((node: Node) => host.appendChild(node));
      document.body.appendChild(host);
    });

    afterEach(() => {
      view.destroy();
      host.remove();
      TestBed.inject(HttpTestingController).match(() => true);
    });

    it('is a link to the events page named with the unread count', () => {
      const link = host.querySelector('a.page-header-notification-button') as HTMLAnchorElement;
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/events');
      expect(link.getAttribute('aria-label')).toBe('Notifications, 2 unread');
      expect(host.querySelector('button.page-header-notification-button')).toBeNull();
    });
  });
});
