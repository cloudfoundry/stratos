import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { Portal, PortalModule } from '@angular/cdk/portal';
import { ChangeDetectionStrategy, AfterViewInit, Component, ElementRef, Injector, OnDestroy, OnInit, afterNextRender, computed, effect, signal, ViewContainerRef, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, ActivatedRouteSnapshot, NavigationEnd, Route, Router, RouterModule } from '@angular/router';
import {
  entityCatalog,
  UserFavoritesDataService,
} from '@stratosui/store';
import { DashboardSignalService } from '../../../core/signals/dashboard-signal.service';
import { DashboardDataService } from '../../../core/dashboard-data.service';
import { Observable, of, Subscription } from 'rxjs';
import { distinctUntilChanged, filter, map, startWith } from 'rxjs/operators';

import { CustomizationService } from '../../../core/customizations.types';
import { naturalCompare } from '../../../shared/utils/natural-sort';
import { EndpointsService } from '../../../core/endpoints.service';
import { IHeaderBreadcrumbLink } from '../../../shared/components/page-header/page-header.types';
import { EndpointReauthReportService } from '../../../shared/services/endpoint-reauth-report.service';
import { SidePanelMode, SidePanelService } from '../../../shared/services/side-panel.service';
import { TabNavService } from '../../../tab-nav.service';
import { PageSideNavComponent, IPageSideNavTab } from '../page-side-nav/page-side-nav.component';
import { PageHeaderService } from './../../../core/page-header-service/page-header.service';
import { SideNavComponent, SideNavItem } from './../side-nav/side-nav.component';
import { nextRegionEntry, regionEntry } from '../../../shared/utils/keyboard-regions';
import { RoutingIndicatorComponent } from '../../../shared/components/routing-indicator/routing-indicator.component';
import { ShowPageHeaderComponent } from '../../../shared/components/page-header/show-page-header/show-page-header.component';

// simplification: hidden or inert controls count as focusable, which keeps
// main out of the tab order (as before); filter by visibility if a page
// with only hidden controls turns up.
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"])';

@Component({
  selector: 'app-dashboard-base',
  templateUrl: './dashboard-base.component.html',
  styleUrls: ['./dashboard-base.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    PortalModule,
    SideNavComponent,
    PageSideNavComponent,
    ShowPageHeaderComponent,
    RoutingIndicatorComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'closeDrawer($event)',
    '(document:keydown.f6)': 'moveRegion($event, false)',
    '(document:keydown.shift.f6)': 'moveRegion($event, true)',
  },
})

export class DashboardBaseComponent implements OnInit, OnDestroy, AfterViewInit {
  pageHeaderService = inject(PageHeaderService);
  private breakpointObserver = inject(BreakpointObserver);
  private router = inject(Router);
  private activatedRoute = inject(ActivatedRoute);
  private endpointsService = inject(EndpointsService);
  tabNavService = inject(TabNavService);
  sidePanelService = inject(SidePanelService);
  private cs = inject(CustomizationService);
  private dashboardSignals = inject(DashboardSignalService);
  private dashboardData = inject(DashboardDataService);
  private userFavorites = inject(UserFavoritesDataService);
  private endpointReauthReport = inject(EndpointReauthReportService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private injector = inject(Injector);

  public activeTabLabel$!: Observable<string>;
  public readonly subNavData = computed<[string | null, Portal<any> | undefined, IPageSideNavTab | null, IHeaderBreadcrumbLink[] | undefined]>(() => {
    const tabNav = this.tabNavService.currentTabHeader();
    return [tabNav ? tabNav.label : null, this.tabNavService.tabSubNav(), tabNav, this.tabNavService.tabSubNavBreadcrumbs()];
  });
  public isMobile$: Observable<boolean> = of(false);
  public sideNavMode$!: Observable<string>;
  public sideNavMode!: string;
  public readonly mainNavState = computed(() => {
    const state = this.dashboardSignals.dashboard();
    return state.isMobile
      ? { mode: 'over', opened: state.isMobileNavOpen || false, iconMode: false }
      : { mode: state.sideNavPinned ? 'side' : 'over', opened: true, iconMode: !state.sidenavOpen };
  });
  public readonly isMobile = this.dashboardSignals.isMobile;
  // Open on a narrow view, the drawer covers the page and Toggle menu.
  private readonly drawerOpen = computed(() => this.dashboardSignals.isMobile() && this.dashboardSignals.isMobileNavOpen());
  private navigatedFromDrawer = false;
  public rightNavState$!: Observable<{ opened: boolean, component?: object, props?: object, }>;
  public noMargin$: Observable<boolean> = of(false);
  private mobileSub: Subscription;
  private resizeObserver?: ResizeObserver;
  private mutationObserver?: MutationObserver;
  public iconModeOpen = false;
  public sideNavWidth = 54;

  sideNavTabs: SideNavItem[] = this.getNavigationRoutes();
  sideNaveMode = 'side';

  readonly previewPanelContainer = viewChild.required('previewPanelContainer', { read: ViewContainerRef });

  public readonly content = viewChild<ElementRef<HTMLElement>>('content');
  private readonly pageHeader = viewChild('pageHeader', { read: ElementRef });
  private readonly sideHelp = viewChild<ElementRef<HTMLElement>>('sideHelp');
  private panelOpener: HTMLElement | null = null;

  showScrollShadow = signal(false);
  mainTabStop = signal(false);

  // Slide-in side panel mode
  sidePanelMode: SidePanelMode = SidePanelMode.Modal;

  constructor() {
    this.noMargin$ = this.router.events.pipe(
      filter(event => event instanceof NavigationEnd),
      map(() => this.isNoMarginView(this.activatedRoute.snapshot)),
      startWith(this.isNoMarginView(this.activatedRoute.snapshot))
    );
    this.isMobile$ = this.breakpointObserver.observe([Breakpoints.Small, Breakpoints.XSmall]).pipe(
      map(breakpoint => breakpoint.matches),
      startWith(false),
      distinctUntilChanged()
    );
    this.mobileSub = this.isMobile$
      .subscribe(isMobile => isMobile ? this.dashboardData.enableMobileNav() : this.dashboardData.disableMobileNav());

    // Focus follows the drawer: to its first item when it opens, and out
    // again when it closes with focus inside (WCAG 2.4.3).
    let wasOpen = false;
    effect(() => {
      const open = this.drawerOpen();
      if (open === wasOpen) {
        return;
      }
      wasOpen = open;
      afterNextRender(() => open ? this.focusDrawer() : this.leaveDrawer(), { injector: this.injector });
    });
    // Focus follows the side panel too: to its first control when it opens,
    // and back to the control that opened it when it closes.
    let panelWasOpen = false;
    effect(() => {
      const open = this.sidePanelService.opened();
      if (open === panelWasOpen) {
        return;
      }
      panelWasOpen = open;
      if (open) {
        const active = document.activeElement;
        this.panelOpener = active instanceof HTMLElement && !this.sideHelp()?.nativeElement.contains(active) ? active : null;
      }
      afterNextRender(() => open ? this.focusSidePanel() : this.leaveSidePanel(), { injector: this.injector });
    });
    // A page change by a link inside the old page takes the link away, and
    // the browser keeps its Tab position where it was: start the new page at
    // its header, so the next Tab is the header's first control (Back). The
    // first page of the dashboard keeps the browser's start, the skip link.
    // Only a new path is a new page: a page that keeps its view and filters
    // in the query keeps focus where the user is.
    let lastPath: string | undefined;
    this.router.events.pipe(filter(event => event instanceof NavigationEnd), takeUntilDestroyed()).subscribe(event => {
      const path = event.urlAfterRedirects.split(/[?#]/)[0];
      const newPage = lastPath !== undefined && path !== lastPath;
      lastPath = path;
      if (newPage) {
        afterNextRender(() => this.focusPageStart(), { injector: this.injector });
      }
    });
    // A link chosen in the drawer closes it.
    this.router.events.pipe(filter(event => event instanceof NavigationEnd), takeUntilDestroyed()).subscribe(() => {
      if (this.drawerOpen()) {
        this.navigatedFromDrawer = true;
        this.dashboardData.closeSideNav();
      }
    });
  }

  // Escape from anywhere, not only inside the drawer: Tab still reaches the
  // page controls it covers, and Escape reveals them without moving focus
  // (WCAG 2.4.11). A key another control has handled is left alone.
  closeDrawer(event: Event) {
    if (this.drawerOpen() && !event.defaultPrevented) {
      this.dashboardData.closeSideNav();
    }
  }

  // F6 and Shift+F6 go to the next or previous region of the page (see
  // keyboard-regions.ts). The SSH terminal keeps F6 for the shell, and F6
  // does nothing while a modal dialog is open: it is the only region. A
  // modeless dialog is one more region; the dialog service puts it at the
  // end of the document, so it comes after the page's regions.
  moveRegion(event: Event, back: boolean) {
    const from = document.activeElement;
    const modalOpen = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
      .some(dialog => dialog.getAttribute('aria-modal') !== 'false' && dialog.checkVisibility());
    if (event.defaultPrevented || from?.closest('.xterm') || modalOpen) {
      return;
    }
    const to = nextRegionEntry(document, from, back);
    if (to) {
      event.preventDefault();
      to.focus();
    }
  }

  // "Back to navigation" lands where F6 does in the side menu: the current
  // page's link.
  backToNavigation(event: Event) {
    event.preventDefault();
    const drawer = this.drawer();
    (drawer && regionEntry(drawer))?.focus();
  }

  private focusSidePanel() {
    const panel = this.sideHelp()?.nativeElement;
    (panel && regionEntry(panel))?.focus();
  }

  // Closing makes the panel inert, which drops focus left inside it. Focus
  // that moved on elsewhere stays there; a page change leaves the opener
  // gone, and the new page sets its own start.
  private leaveSidePanel() {
    const opener = this.panelOpener;
    this.panelOpener = null;
    const active = document.activeElement;
    if (active && active !== document.body && !this.sideHelp()?.nativeElement.contains(active)) {
      return;
    }
    if (opener?.isConnected) {
      opener.focus();
    }
  }

  private drawer(): HTMLElement | null {
    return this.host.nativeElement.querySelector('#main-nav-drawer');
  }

  private focusPageStart() {
    const active = document.activeElement;
    if (active && active !== document.body) {
      return;
    }
    const host = this.pageHeader()?.nativeElement as HTMLElement | undefined;
    const header = host?.querySelector<HTMLElement>('header');
    (header ?? this.content()?.nativeElement)?.focus({ preventScroll: true });
  }

  private focusDrawer() {
    this.drawer()?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }

  // Focus left inside the closed (inert) drawer would be lost: send it to
  // the new page after a link, otherwise back to Toggle menu.
  private leaveDrawer() {
    const toPage = this.navigatedFromDrawer;
    this.navigatedFromDrawer = false;
    const active = document.activeElement;
    if (active && active !== document.body && !this.drawer()?.contains(active)) {
      return;
    }
    const target = toPage ? this.content()?.nativeElement : document.querySelector<HTMLElement>('[aria-controls="main-nav-drawer"]');
    target?.focus();
  }

  ngAfterViewInit() {
    this.sidePanelService.setContainer(this.previewPanelContainer());

    const el = this.content()?.nativeElement;
    if (!el) return;
    this.updateScrollShadow(el);

    // Viewport/container size changes shift clientHeight.
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateScrollShadow());
      this.resizeObserver.observe(el);
    }

    // Route swaps, async-rendered content and native <details> toggles change
    // scrollHeight without any scroll or resize event.
    if (typeof MutationObserver !== 'undefined') {
      this.mutationObserver = new MutationObserver(() => this.updateScrollShadow());
      // attributes:true catches native <details> open-toggles, which change
      // scrollHeight without adding or removing nodes.
      this.mutationObserver.observe(el, { childList: true, subtree: true, attributes: true });
    }
  }

  ngOnInit() {
    // Register all health checks for endpoint types that support this
    entityCatalog.getAllEndpointTypes().forEach(epType => {
      if (epType && epType.definition && epType.definition.healthCheck) {
        this.endpointsService.registerHealthCheck(epType.definition.healthCheck);
      }
    });

    // CF current-user roles now fetch via CfEndpointRoleSyncService's signal
    // effect on connected CF endpoints (favorites/roles island Wave 2) — no
    // dashboard-load dispatch needed.
    // Initialize user favorites - fire and forget, no subscription needed
    this.userFavorites.load();

    // Once-per-session arrival report of endpoints that already need
    // re-authentication - fire and forget, no subscription needed.
    void this.endpointReauthReport.reportOnce();
  }

  ngOnDestroy() {
    if (this.mobileSub) {
      this.mobileSub.unsubscribe();
    }
    this.resizeObserver?.disconnect();
    this.mutationObserver?.disconnect();
    this.sidePanelService.unsetContainer();
  }

  onContentScroll(event: Event) {
    const el = event.target as HTMLElement;
    this.updateScrollShadow(el);
  }

  // The skip link focuses the main landmark itself; the default fragment
  // navigation would go through the router and leave focus on the link.
  skipToContent(event: Event) {
    event.preventDefault();
    this.content()?.nativeElement.focus();
  }

  private updateScrollShadow(el?: HTMLElement) {
    if (!el) {
      el = this.content()?.nativeElement;
    }
    if (!el) return;
    const hasMore = el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    if (this.showScrollShadow() !== hasMore) {
      this.showScrollShadow.set(hasMore);
    }
    // WCAG 2.1.1: a page that scrolls with nothing focusable in it can only
    // be scrolled from the keyboard if main itself takes a tab stop. A page
    // with controls keeps main out of the tab order: arrow keys scroll it
    // once focus is inside.
    const tabStop = el.scrollHeight > el.clientHeight && !el.querySelector(FOCUSABLE);
    if (this.mainTabStop() !== tabStop) {
      this.mainTabStop.set(tabStop);
    }
  }

  isNoMarginView(route: ActivatedRouteSnapshot): boolean {
    while (route.firstChild) {
      route = route.firstChild;
      if (route.data.uiNoMargin) {
        return true;
      }
    }
    return false;
  }

  private getNavigationRoutes(): SideNavItem[] {
    let navItems = this.collectNavigationRoutes('', this.router.config);

    // Sort by name
    navItems = navItems.sort((a: SideNavItem, b: SideNavItem) => naturalCompare(a.label, b.label));

    // Sort by position
    navItems = navItems.sort((a: SideNavItem, b: SideNavItem) => {
      const posA = a.position ? a.position : 99;
      const posB = b.position ? b.position : 99;
      return posA - posB;
    });

    return navItems;
  }

  private collectNavigationRoutes(path: string | undefined, routes: Route[] | undefined): SideNavItem[] {
    if (!routes) {
      return [];
    }
    return routes.reduce((nav: SideNavItem[], route: Route) => {
      if (route.data && route.data.stratosNavigation) {
        const item: SideNavItem = {
          ...route.data.stratosNavigation,
          link: path + '/' + route.path
        };
        if (item.requiresEndpointType) {
          // Upstream always likes to show Cloud Foundry related endpoints - other distributions can change this behaviour
          const alwaysShowNavFor = this.cs.get().alwaysShowNavForEndpointTypes;
          const alwaysShow = alwaysShowNavFor ?
            alwaysShowNavFor(item.requiresEndpointType) : (item.requiresEndpointType === 'cf');
          item.hidden = alwaysShow ? signal(false) : this.endpointsService.noConnectedEndpointOfType(item.requiresEndpointType);
        } else if (item.requiresPersistence) {
          item.hidden = this.endpointsService.disablePersistenceFeatures;
        }
        // Backwards compatibility (text became label)
        if (!item.label && !!item.text) {
          item.label = item.text;
        }
        nav.push(item);
      }

      const navs = this.collectNavigationRoutes(route.path, route.children);
      return nav.concat(navs);
    }, []);
  }
}
