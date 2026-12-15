import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, provideZonelessChangeDetection } from '@angular/core';
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { Router } from '@angular/router';
import { Portal } from '@angular/cdk/portal';
import { EndpointModel, EndpointsDataService, EntityCatalogHelper, EntityCatalogHelpers, entityCatalog } from '@stratosui/store';
import { generateVulnscanEntities, VULNSCAN_ROUTES } from '@stratosui/vulnscan';
import { BaseTestModulesNoShared, STORE_TEST_PROVIDERS, BASE_TEST_PROVIDERS } from '@test-framework/core-test.helper';
import { DashboardDataService } from '../../../core/dashboard-data.service';
import { PageHeaderService } from '../../../core/page-header-service/page-header.service';
import { SidePanelService } from '../../../shared/services/side-panel.service';
import { SharedModule } from '../../../shared/shared.module';
import { TabNavService } from '../../../tab-nav.service';
import { MetricsService } from '../../metrics/services/metrics-service';
import { PageSideNavComponent } from '../page-side-nav/page-side-nav.component';
import { SideNavComponent } from '../side-nav/side-nav.component';
import { DashboardBaseComponent } from './dashboard-base.component';

@Component({ template: '<button type="button">Close</button>', standalone: true })
class PanelContentStubComponent {}

describe('DashboardBaseComponent', () => {
  let component: DashboardBaseComponent;
  let fixture: ComponentFixture<DashboardBaseComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        ...BaseTestModulesNoShared,
        SharedModule,
        DashboardBaseComponent,
        SideNavComponent,
        PageSideNavComponent,
      ],
      providers: [
        PageHeaderService,
        MetricsService,
        TabNavService,
        SidePanelService,
        ...STORE_TEST_PROVIDERS,
        ...BASE_TEST_PROVIDERS,
        provideZonelessChangeDetection(),
      ],
    });

    // Set up entity catalog helper from DI
    // Entities are registered automatically via BaseTestModulesNoShared's CATALOGUE_ENTITIES provider
    const helper = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(helper);

    TestBed.compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(DashboardBaseComponent);
    component = fixture.componentInstance;
    // Not rendered here: the first render runs ngOnInit, which requires full catalog setup
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  // The main navigation follows the dashboard state: a drawer on a phone,
  // pinned beside the page or over it on a desktop.
  it('derives the main navigation from the dashboard state', () => {
    const data = TestBed.inject(DashboardDataService);
    data.setSideNavPinned(true);
    expect(component.mainNavState().mode).toBe('side');
    data.setSideNavPinned(false);
    expect(component.mainNavState().mode).toBe('over');

    data.enableMobileNav();
    expect(component.mainNavState()).toEqual({ mode: 'over', opened: false, iconMode: false });
  });

  // WCAG 2.4.3 / 2.4.7: on a narrow view the closed drawer only slides off
  // screen, so Tab walked its links with the focus drawn nowhere.
  describe('main navigation drawer', () => {
    const drawer = (): HTMLElement => fixture.nativeElement.querySelector('.dashboard-side-nav');

    it('is out of the tab order and accessibility tree while closed', async () => {
      TestBed.inject(DashboardDataService).enableMobileNav();
      await fixture.whenStable();
      expect(drawer().hasAttribute('inert')).toBe(true);
    });

    it('is reachable while open', async () => {
      const data = TestBed.inject(DashboardDataService);
      data.enableMobileNav();
      data.toggleSideNav();
      await fixture.whenStable();
      expect(drawer().hasAttribute('inert')).toBe(false);
    });

    it('is reachable beside the page on a wide view', async () => {
      await fixture.whenStable();
      expect(drawer().hasAttribute('inert')).toBe(false);
    });

    // The open drawer covers the page and its own Toggle menu button, so
    // focus moves with it: in on open, back out on close.
    describe('open on a narrow view', () => {
      let data: DashboardDataService;
      let toggle: HTMLButtonElement;

      beforeEach(async () => {
        document.body.appendChild(fixture.nativeElement);
        toggle = document.createElement('button');
        toggle.setAttribute('aria-controls', 'main-nav-drawer');
        document.body.appendChild(toggle);
        data = TestBed.inject(DashboardDataService);
        data.enableMobileNav();
        await fixture.whenStable();
        toggle.focus();
        data.toggleSideNav();
        await fixture.whenStable();
      });

      afterEach(() => {
        fixture.nativeElement.remove();
        toggle.remove();
      });

      it('takes focus to its first item when it opens', () => {
        expect(drawer().contains(document.activeElement)).toBe(true);
      });

      it('closes on Escape and returns focus to Toggle menu', async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await fixture.whenStable();
        expect(drawer().hasAttribute('inert')).toBe(true);
        expect(document.activeElement).toBe(toggle);
      });

      // WCAG 2.4.11: the open drawer covers page controls that Tab still
      // reaches; Escape from anywhere reveals them without moving focus.
      it('closes on Escape from the page and leaves focus where it is', async () => {
        const outside = document.createElement('button');
        document.body.appendChild(outside);
        outside.focus();
        outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await fixture.whenStable();
        expect(drawer().hasAttribute('inert')).toBe(true);
        expect(document.activeElement).toBe(outside);
        outside.remove();
      });

      it('returns focus to Toggle menu when a control inside closes it', async () => {
        data.toggleSideNav();
        await fixture.whenStable();
        expect(document.activeElement).toBe(toggle);
      });

      it('closes when a link is chosen and gives focus to the new page', async () => {
        await TestBed.inject(Router).navigateByUrl('/');
        await fixture.whenStable();
        expect(drawer().hasAttribute('inert')).toBe(true);
        expect(document.activeElement).toBe(fixture.nativeElement.querySelector('main#main-content'));
      });
    });
  });

  describe('side panel', () => {
    const panel = (): HTMLElement => fixture.nativeElement.querySelector('.dashboard-side-help-outer');

    beforeEach(async () => {
      await fixture.whenStable();
    });

    // An open panel keeps its Escape listener on the document; close it
    // here, as a page change does in the app, before the host goes.
    afterEach(() => {
      const service = TestBed.inject(SidePanelService);
      if (service.opened()) {
        service.hide();
      }
    });

    // The closed panel sits off screen but was a role="button" tabindex="0"
    // div, so Tab landed in it and its whole text became one button name.
    it('is a labelled panel, not a button', () => {
      expect(panel().getAttribute('role')).not.toBe('button');
      expect(panel().hasAttribute('tabindex')).toBe(false);
      expect(panel().tagName).toBe('ASIDE');
      expect(panel().getAttribute('aria-label')).toBeTruthy();
    });

    it('is out of the tab order and accessibility tree while closed', () => {
      expect(panel().hasAttribute('inert')).toBe(true);
    });

    it('is reachable while open', async () => {
      TestBed.inject(SidePanelService).open();
      await fixture.whenStable();
      expect(panel().hasAttribute('inert')).toBe(false);
    });

    // Opening the panel left focus on the control that opened it, with the
    // panel last in the page, and closing it dropped focus to the page body.
    describe('focus', () => {
      let service: SidePanelService;
      let opener: HTMLButtonElement;
      const close = (): HTMLButtonElement => panel().querySelector('button')!;

      beforeEach(async () => {
        document.body.appendChild(fixture.nativeElement);
        opener = document.createElement('button');
        document.body.appendChild(opener);
        opener.focus();
        service = TestBed.inject(SidePanelService);
        service.show(PanelContentStubComponent);
        await fixture.whenStable();
      });

      afterEach(() => {
        fixture.nativeElement.remove();
        opener.remove();
      });

      it('moves to the panel when it opens', () => {
        expect(document.activeElement).toBe(close());
      });

      it('returns to the control that opened it when it closes', async () => {
        close().focus();
        service.hide();
        await fixture.whenStable();
        expect(document.activeElement).toBe(opener);
      });

      it('returns to the control that opened it on Escape', async () => {
        close().focus();
        close().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await fixture.whenStable();
        expect(panel().hasAttribute('inert')).toBe(true);
        expect(document.activeElement).toBe(opener);
      });

      it('stays where it moved to when the panel closes', async () => {
        const elsewhere = document.createElement('button');
        document.body.appendChild(elsewhere);
        elsewhere.focus();
        service.hide();
        await fixture.whenStable();
        expect(document.activeElement).toBe(elsewhere);
        elsewhere.remove();
      });

      it('is an F6 region while open', () => {
        expect(panel().getAttribute('data-keyboard-region')).toBe('side-panel');
      });
    });
  });

  // F6 and Shift+F6 move between the page's regions, so a keyboard user does
  // not Tab through the side menu, header and action bar to reach a region.
  describe('F6 regions', () => {
    const root = (): HTMLElement => fixture.nativeElement;
    const press = (back = false) => {
      const event = new KeyboardEvent('keydown', { key: 'F6', shiftKey: back, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(event);
      return event;
    };
    const inMenu = () => root().querySelector('#main-nav-drawer')!.contains(document.activeElement);
    let filters: HTMLElement;
    let filter: HTMLSelectElement;

    beforeEach(async () => {
      document.body.appendChild(root());
      await fixture.whenStable();
      filters = document.createElement('div');
      filters.setAttribute('data-keyboard-region', 'list-filters');
      filter = document.createElement('select');
      filters.appendChild(filter);
      root().querySelector('main')!.appendChild(filters);
      (document.activeElement as HTMLElement | null)?.blur();
    });

    afterEach(() => {
      root().remove();
    });

    it('marks the side menu as a region', () => {
      expect(root().querySelector('#main-nav-drawer')!.getAttribute('data-keyboard-region')).toBe('side-menu');
    });

    it('goes from region to region with F6 and back with Shift+F6', () => {
      const event = press();
      expect(inMenu()).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      press();
      expect(document.activeElement).toBe(filter);
      press(true);
      expect(inMenu()).toBe(true);
    });

    it('wraps round from the last region to the first', () => {
      filter.focus();
      press();
      expect(inMenu()).toBe(true);
    });

    it('leaves F6 to the SSH terminal', () => {
      const terminal = document.createElement('div');
      terminal.className = 'xterm';
      const input = document.createElement('textarea');
      terminal.appendChild(input);
      root().querySelector('main')!.appendChild(terminal);
      input.focus();
      const event = press();
      expect(document.activeElement).toBe(input);
      expect(event.defaultPrevented).toBe(false);
    });

    // As the dialog service builds them: appended to the document, outside
    // the layout; a modeless one is marked as a region.
    const openDialog = (modeless: boolean) => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', modeless ? 'false' : 'true');
      if (modeless) {
        dialog.setAttribute('data-keyboard-region', '');
      }
      const cancel = document.createElement('button');
      dialog.appendChild(cancel);
      document.body.appendChild(dialog);
      return { dialog, cancel };
    };

    it('does nothing while a modal dialog is open', () => {
      const { dialog, cancel } = openDialog(false);
      cancel.focus();
      const event = press();
      expect(document.activeElement).toBe(cancel);
      expect(event.defaultPrevented).toBe(false);
      dialog.remove();
    });

    it('takes an open modeless dialog as the last region', () => {
      const { dialog, cancel } = openDialog(true);
      filter.focus();
      press();
      expect(document.activeElement).toBe(cancel);
      press();
      expect(inMenu()).toBe(true);
      press(true);
      expect(document.activeElement).toBe(cancel);
      press(true);
      expect(document.activeElement).toBe(filter);
      dialog.remove();
    });
  });

  // The twin of the skip link: from the top of the page back to the side
  // menu, for users who do not know F6.
  describe('Back to navigation link', () => {
    const root = (): HTMLElement => fixture.nativeElement;
    const link = (): HTMLAnchorElement | null => root().querySelector('a[href="#main-nav-drawer"]');
    const focusable = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

    beforeEach(async () => {
      document.body.appendChild(root());
      await fixture.whenStable();
    });

    afterEach(() => {
      root().remove();
    });

    it('is the first stop after the side menu, before the page header', () => {
      const stops = [...root().querySelectorAll(focusable)];
      const drawer = root().querySelector('#main-nav-drawer')!;
      const afterMenu = stops.find(s => drawer.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING && !drawer.contains(s));
      expect(afterMenu).toBe(link());
      expect(link()!.textContent!.trim()).toBe('Back to navigation');
      expect(link()!.compareDocumentPosition(root().querySelector('app-show-page-header')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('is in a landmark of its own, and no F6 region', () => {
      expect(link()!.closest('nav')?.getAttribute('aria-label')).toBe('Skip links');
      expect(link()!.closest('[data-keyboard-region]')).toBeNull();
    });

    it('moves focus into the side menu when used', () => {
      link()!.click();
      expect(root().querySelector('#main-nav-drawer')!.contains(document.activeElement)).toBe(true);
    });

    it('is left out on a narrow view, where Toggle menu opens the menu', async () => {
      TestBed.inject(DashboardDataService).enableMobileNav();
      await fixture.whenStable();
      expect(link()).toBeNull();
    });
  });

  // WCAG 2.4.1 Bypass Blocks (#4176): the first Tab stop skips the side nav
  // and header and lands on the page content.
  describe('skip link', () => {
    const root = (): HTMLElement => fixture.nativeElement;
    const focusable = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

    beforeEach(async () => {
      document.body.appendChild(root());
      await fixture.whenStable();
    });

    afterEach(() => {
      root().remove();
    });

    it('is the first focusable element and names the page content', () => {
      const first = root().querySelector(focusable) as HTMLAnchorElement;
      expect(first?.textContent?.trim()).toBe('Skip to main content');
      expect(first.getAttribute('href')).toBe('#main-content');
    });

    it('targets a main landmark that wraps the routed page and can take focus', () => {
      const main = root().querySelector('main#main-content') as HTMLElement;
      expect(main).toBeTruthy();
      expect(main.getAttribute('tabindex')).toBe('-1');
      expect(main.querySelector('router-outlet')).toBeTruthy();
    });

    it('moves focus to the main landmark when used', () => {
      const link = root().querySelector('a[href="#main-content"]') as HTMLAnchorElement;
      link.click();
      expect(document.activeElement).toBe(root().querySelector('main#main-content'));
    });
  });

  // The bar sits outside main: unnamed, its content was in no landmark, and
  // the tab's name looked like a heading without being one (WCAG 1.3.1).
  it('puts the sub-nav bar in a named region with the tab name as its heading', async () => {
    vi.spyOn(TestBed.inject(Router), 'isActive').mockReturnValue(true);
    TestBed.inject(TabNavService).setTabs([{ label: 'Summary', link: '/applications/cf/app/summary' }]);
    await fixture.whenStable();
    const bar = fixture.nativeElement.querySelector('section[data-keyboard-region="action-bar"]') as HTMLElement;
    expect(bar?.getAttribute('aria-label')).toBe('Page actions');
    expect(bar.querySelector('h2')?.textContent?.trim()).toBe('Summary');
  });

  // WCAG 2.1.1 / 4.1.2: a breadcrumb that leads somewhere was a span with
  // RouterLink: a tab stop with no link role, and Enter did nothing.
  it('draws a breadcrumb that leads somewhere as a link', async () => {
    TestBed.inject(TabNavService).addSubNav(undefined as unknown as Portal<unknown>, false, [
      { value: 'my-org', routerLink: '/cloud-foundry/cf/organizations/org' },
      { value: 'my-space' },
    ]);
    await fixture.whenStable();
    const crumbs = [...fixture.nativeElement.querySelectorAll('.page-header-sub-nav-breadcrumb')] as HTMLElement[];
    expect(crumbs.map(c => [c.tagName, c.textContent?.trim()])).toEqual([['A', 'my-org'], ['SPAN', 'my-space']]);
    expect(crumbs[0].getAttribute('href')).toBe('/cloud-foundry/cf/organizations/org');
    expect(crumbs[0].hasAttribute('tabindex')).toBe(false);
  });

  // A page change by a link inside the page takes that link away, and the
  // browser keeps its Tab position where the link was: Tab then ran through
  // the rest of the new page and out of it before reaching the page's own
  // controls. The new page starts at its header instead, so the next Tab is
  // the header's first control (Back).
  describe('focus after a page change', () => {
    const root = (): HTMLElement => fixture.nativeElement;
    let header: HTMLElement;

    beforeEach(async () => {
      document.body.appendChild(root());
      await fixture.whenStable();
      header = document.createElement('header');
      header.tabIndex = -1;
      root().querySelector('app-show-page-header')!.appendChild(header);
      TestBed.inject(Router).resetConfig([
        { path: '', component: PanelContentStubComponent },
        { path: 'other', component: PanelContentStubComponent },
      ]);
      await TestBed.inject(Router).navigateByUrl('/');
      await fixture.whenStable();
    });

    afterEach(() => {
      root().remove();
    });

    // The browser's own start: the next Tab is the skip link.
    it('leaves focus alone on the first page', () => {
      expect(document.activeElement).toBe(document.body);
    });

    it('starts the new page at its header when the old page took focus with it', async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      await TestBed.inject(Router).navigateByUrl('/other');
      await fixture.whenStable();
      expect(document.activeElement).toBe(header);
    });

    // A page that keeps its view and filters in the query is not a new page.
    it('keeps focus where it is when only the query changes', async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      await TestBed.inject(Router).navigateByUrl('/?page=2');
      await fixture.whenStable();
      expect(document.activeElement).toBe(document.body);
      await TestBed.inject(Router).navigateByUrl('/?page=3#top');
      await fixture.whenStable();
      expect(document.activeElement).toBe(document.body);
    });

    it('leaves focus on a control that is still there', async () => {
      const link = root().querySelector('a[href="#main-content"]') as HTMLAnchorElement;
      link.focus();
      await TestBed.inject(Router).navigateByUrl('/?page=3');
      await fixture.whenStable();
      expect(document.activeElement).toBe(link);
    });
  });

  // WCAG 2.1.1 Keyboard: a page that scrolls but holds nothing focusable
  // (build packs, feature flags, quotas) gives the keyboard no way to
  // scroll it, so main joins the tab order for as long as that is true.
  describe('scroll area', () => {
    const main = (): HTMLElement => fixture.nativeElement.querySelector('main#main-content');
    const scrolls = (el: HTMLElement, yes: boolean) => {
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: 100 });
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: yes ? 500 : 100 });
    };
    const update = async () => {
      component.onContentScroll({ target: main() } as unknown as Event);
      await fixture.whenStable();
    };

    beforeEach(async () => {
      await fixture.whenStable();
    });

    it('takes a tab stop while it scrolls and holds nothing focusable', async () => {
      scrolls(main(), true);
      await update();
      expect(main().getAttribute('tabindex')).toBe('0');
    });

    it('stays out of the tab order while it holds something focusable', async () => {
      scrolls(main(), true);
      main().firstElementChild!.appendChild(document.createElement('button'));
      await update();
      expect(main().getAttribute('tabindex')).toBe('-1');
    });

    it('leaves the tab order again when it stops scrolling', async () => {
      scrolls(main(), true);
      await update();
      scrolls(main(), false);
      await update();
      expect(main().getAttribute('tabindex')).toBe('-1');
    });
  });

  // The Vulnerabilities item belongs to the vulnscan package and shows only
  // once a scanner is registered: it is not a connection, so an endpoint of
  // the type counts at once.
  describe('Vulnerabilities menu entry', () => {
    const vulnerabilities = () => {
      const created = TestBed.createComponent(DashboardBaseComponent).componentInstance;
      return created.sideNavTabs.find(tab => tab.label === 'Vulnerabilities');
    };

    beforeEach(() => {
      TestBed.inject(Router).resetConfig(VULNSCAN_ROUTES);
      generateVulnscanEntities().forEach(entity => entityCatalog.register(entity));
    });

    it('no vulnscan endpoint → no Vulnerabilities nav item', () => {
      const item = vulnerabilities();

      expect(item).toBeDefined();
      expect(item!.hidden!()).toBe(true);
    });

    it('shows once a vulnscan endpoint is registered', () => {
      (TestBed.inject(EndpointsDataService) as any)._endpoints.set(new Map([
        ['vs-1', { guid: 'vs-1', name: 'scanner', cnsi_type: 'vulnscan' } as EndpointModel],
      ]));

      expect(vulnerabilities()!.hidden!()).toBe(false);
    });

    it('stays hidden for an endpoint of another type', () => {
      (TestBed.inject(EndpointsDataService) as any)._endpoints.set(new Map([
        ['k-1', { guid: 'k-1', name: 'kube', cnsi_type: 'k8s', connectionStatus: 'connected' } as EndpointModel],
      ]));

      expect(vulnerabilities()!.hidden!()).toBe(true);
    });
  });
});
