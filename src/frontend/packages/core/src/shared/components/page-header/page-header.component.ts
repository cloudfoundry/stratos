import { TemplatePortal } from '@angular/cdk/portal';
import { CommonModule, Location } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, AfterViewInit, Component, HostListener, OnDestroy, TemplateRef, ViewContainerRef, computed, effect, inject, input, linkedSignal, Signal, signal, untracked, viewChild } from '@angular/core';
import { RouterModule, ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  InternalEventSeverity,
  IFavoriteMetadata,
  UserFavorite,
  RecentlyVisitedDataService,
  AuthTokenEnvelope,
} from '@stratosui/store';
import { StratosBrandingService } from '../../../../../theme/stratos-branding.service';
import { DashboardSignalService } from '../../../core/signals/dashboard-signal.service';
import { DashboardDataService } from '../../../core/dashboard-data.service';
import { PageHistoryService, isHeaderPage } from '../../../core/page-history.service';
import { getTime } from 'date-fns';
import { firstValueFrom, Observable, shareReplay } from 'rxjs';
import { map } from 'rxjs/operators';
import { TailwindSnackBarService } from '../../services/tailwind-snackbar.service';

import { StratosActionType } from '../../../core/extension/extension-service';
import { CurrentUserPermissionsService } from '../../../core/permissions/current-user-permissions.service';
import { StratosCurrentUserPermissions } from '../../../core/permissions/stratos-user-permissions.checker';
import { userFullName, UserProfileService } from '../../../core/user-profile.service';
import { IPageSideNavTab } from '../../../features/dashboard/page-side-nav/page-side-nav.component';
import { TabNavService } from '../../../tab-nav.service';
import { GlobalEventService } from '../../global-events.service';
import { EndpointsService } from './../../../core/endpoints.service';
import { environment } from './../../../environments/environment';
import { BREADCRUMB_LEAD, BREADCRUMB_URL_PARAM, HOME_BREADCRUMB_KEY, IHeaderBreadcrumb, IHeaderBreadcrumbLink } from './page-header.types';
import { EntityFavoriteStarComponent } from '../../../core/entity-favorite-star/entity-favorite-star.component';
import { CustomTooltipDirective } from '../custom-tooltip/custom-tooltip.directive';
import { ExtensionButtonsComponent } from '../extension-buttons/extension-buttons.component';
import { RecentEntitiesComponent } from '../recent-entities/recent-entities.component';
import { UserAvatarComponent, avatarInitials } from '../user-avatar/user-avatar.component';
import { PageHeaderEventsComponent } from './page-header-events/page-header-events.component';
import { ThemeToggleComponent } from '../theme-toggle/theme-toggle.component';
import { BreadcrumbsComponent, isPlainClick } from '../breadcrumbs/breadcrumbs.component';

// Shared between the anchor's target and the popup window.open call, so both
// modes address the same window and reuse it on repeat clicks.
const DOCUMENTATION_WINDOW_NAME = 'stratos-docs';

@Component({
  selector: 'app-page-header',
  templateUrl: './page-header.component.html',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    CustomTooltipDirective,
    EntityFavoriteStarComponent,
    ExtensionButtonsComponent,
    RecentEntitiesComponent,
    UserAvatarComponent,
    PageHeaderEventsComponent,
    ThemeToggleComponent,
    BreadcrumbsComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PageHeaderComponent implements OnDestroy, AfterViewInit {
  private recents = inject(RecentlyVisitedDataService);
  private route = inject(ActivatedRoute);
  private tabNavService = inject(TabNavService);
  private router = inject(Router);
  private userProfileService = inject(UserProfileService);
  private cups = inject(CurrentUserPermissionsService);
  private endpointsService = inject(EndpointsService);
  private currentUserPermissionsService = inject(CurrentUserPermissionsService);
  private http = inject(HttpClient);
  private snackBarService = inject(TailwindSnackBarService);
  private dashboardSignals = inject(DashboardSignalService);
  private dashboardData = inject(DashboardDataService);
  private viewContainerRef = inject(ViewContainerRef);
  private branding = inject(StratosBrandingService);
  private pageHistory = inject(PageHistoryService);
  private location = inject(Location);

  // Back: the page before this one in the tab, while it is a console page.
  readonly backTo = this.pageHistory.previous;
  // About, Profile, API Keys and Notifications work like a dialog over the
  // page the user was on: Close goes back there, as a dialog closes, so the
  // header pages leave the tab's history (Home when the tab opened here).
  readonly closeTo = computed(() => {
    const here = this.pageHistory.current();
    if (!here || !isHeaderPage(here.url)) {
      return null;
    }
    const page = this.pageHistory.returnPage() ?? { url: '/home', title: 'Home' };
    return { url: page.url, title: page.title || 'the page you were on' };
  });

  closePage(event: MouseEvent) {
    if (isPlainClick(event)) {
      event.preventDefault();
      this.pageHistory.close();
    }
  }

  goBack() {
    this.location.back();
  }

  // Operator-configured docs link, https-validated by the branding service.
  public documentationUrl = computed(() => this.branding.getDocumentationUrl());
  public documentationTarget = computed(() => this.branding.getDocumentationTarget());
  // Operators can rename "documentation" to whatever they call their docs.
  public documentationLabel = computed(() => this.branding.getDocumentationLabel());
  public documentationTooltip = computed(() =>
    `Open ${this.documentationLabel()} in a reusable tab or window`
  );

  // Word toggle, behaving like the home page's sort button: the label shows the
  // current state and the tooltip says what clicking will do.
  public documentationTargetLabel = computed(() =>
    this.documentationTarget() === 'popup' ? 'Window' : 'Tab'
  );
  public documentationTargetTooltip = computed(() =>
    this.documentationTarget() === 'popup'
      ? `Opens in a separate window — click to use a tab instead`
      : `Opens in a tab — click to use a separate window instead`
  );

  /**
   * In 'tab' mode the anchor does the work unaided, so middle-click and
   * cmd-click keep behaving normally. Only 'popup' needs intercepting, because
   * a window features string has no markup equivalent.
   *
   * The named target is what makes repeat clicks reuse one window instead of
   * piling up; it only works while this window remains the opener, which is why
   * there is deliberately no rel="noopener" here. See #5690.
   */
  openDocumentation(event: MouseEvent, url: string): void {
    if (this.documentationTarget() !== 'popup') {
      return;
    }
    event.preventDefault();
    window.open(url, DOCUMENTATION_WINDOW_NAME, 'width=1024,height=900');
  }

  public canAPIKeys: Signal<boolean>;
  // Which of the bound breadcrumb sets to show: the URL's ?breadcrumbs= value.
  private breadcrumbKey = signal<string | null>(null);
  public eventSeverity = InternalEventSeverity;

  readonly isMobile = this.dashboardSignals.isMobile;
  readonly isMobileNavOpen = this.dashboardSignals.isMobileNavOpen;

  public environment = environment;

  // Menu state for Tailwind dropdowns
  public readonly isHistoryMenuOpen = signal(false);
  public readonly isUserMenuOpen = signal(false);
  public readonly isTokenMenuOpen = signal(false);
  // The id of the open menu's button (its panel's id adds 'Panel'), or null.
  private readonly openMenu = computed(() => this.isUserMenuOpen() ? 'userMenu'
    : this.isTokenMenuOpen() ? 'tokenMenu'
    : this.isHistoryMenuOpen() ? 'historyMenu'
    : null);

  readonly pageHeaderTmpl = viewChild.required<TemplateRef<any>>('pageHeaderTmpl');

  // Our own portal, registered with TabNavService in ngAfterViewInit. Page
  // headers can nest (a page in another page's outlet, or inside a modal);
  // the service shows the one created last, whichever was ready first.
  private myPortal: TemplatePortal<any> | null = null;
  private readonly order = this.tabNavService.nextPageHeaderOrder();

  readonly hideSideNavButton = input(false);

  readonly hideEndpointErrors = input(false);

  readonly hideMenu = input(false);

  readonly endpointIds = input<string[]>();

  // Published to the side navigation by the effects in the constructor.
  readonly tabs = input<IPageSideNavTab[]>();

  readonly tabsHeader = input<string>();

  readonly showUnderFlow = input(false);

  readonly showHistory = input(true);
  // The logout-only menu never offers the history.
  readonly historyVisible = computed(() => !this.logoutOnly() && this.showHistory());

  private readonly eventService = inject(GlobalEventService);
  public readonly events = this.eventService.events;
  public readonly unreadEventCount = computed(() => this.events().filter(event => !event.read).length);

  readonly favorite = input<UserFavorite<IFavoriteMetadata> | null>();
  // The favorite the star is shown for: the last one bound that can be
  // favorited. A later null, or the same entity again, leaves it in place.
  readonly shownFavorite = linkedSignal<
    UserFavorite<IFavoriteMetadata> | null | undefined,
    UserFavorite<IFavoriteMetadata> | undefined
  >({
    source: this.favorite,
    computation: (favorite, previous) => {
      const shown = previous?.value;
      if (favorite && (!shown || favorite.guid !== shown.guid) && favorite.canFavorite()) {
        return favorite;
      }
      return shown;
    },
  });

  public readonly user = this.userProfileService.userProfile;
  public readonly username = computed(() => {
    const profile = this.user();
    if (!profile) {
      return null;
    }
    return userFullName(profile) || profile.userName;
  });
  public readonly allowGravatar = this.dashboardSignals.gravatarEnabled;
  // The avatar's initials are text on the button, so the name starts with
  // them: a speech input user can say what they see (WCAG 2.5.3).
  public readonly userMenuLabel = computed(() => {
    const initials = avatarInitials(this.user(), this.allowGravatar());
    return initials ? `${initials}, user menu` : 'User menu';
  });
  public canLogout: Signal<boolean>;
  public authToken$!: Observable<string>;
  public refreshToken$!: Observable<string>;
  public tokenExpiry$!: Observable<Date | null>;

  public actionsKey: StratosActionType | null;

  readonly breadcrumbs = input<IHeaderBreadcrumb[] | null>();
  // The breadcrumb set the URL's key selects. null, which renders no
  // breadcrumbs element at all, only while [breadcrumbs] is not bound.
  readonly breadcrumbDefinitions = computed<IHeaderBreadcrumbLink[] | null>(() => {
    const trail = this.ownBreadcrumbs();
    // A header page leads back to the page the user was on, as Close does.
    const close = this.closeTo();
    if (!close) {
      return trail;
    }
    // A trail that starts at the return page (Diagnostics: About) leads back
    // through that crumb, once.
    const rest = trail?.[0]?.routerLink === close.url ? trail.slice(1) : trail ?? [];
    return [{ value: close.title, routerLink: close.url, action: () => this.pageHistory.close() }, ...rest];
  });

  private ownBreadcrumbs(): IHeaderBreadcrumbLink[] | null {
    if (this.breadcrumbKey() === HOME_BREADCRUMB_KEY) {
      return [{ value: 'Home', routerLink: '/home' }];
    }
    const breadcrumbs = this.breadcrumbs();
    return breadcrumbs === undefined ? null : this.getBreadcrumb(breadcrumbs);
  }

  // Used when non-admin logs in with no-endpoints -> only show logout in the menu
  readonly logoutOnly = input<boolean>();

  private breadcrumbLead = inject(BREADCRUMB_LEAD, { optional: true });

  private getBreadcrumb(breadcrumbs: IHeaderBreadcrumb[] | null) {
    if (!breadcrumbs || !breadcrumbs.length) {
      return [];
    }
    const trail = this.getBreadcrumbFromKey(breadcrumbs).breadcrumbs;
    const first = trail[0]?.routerLink;
    const lead = typeof first === 'string' ? this.breadcrumbLead?.(first) : null;
    return lead ? [lead, ...trail] : trail;
  }

  private getBreadcrumbFromKey(breadcrumbs: IHeaderBreadcrumb[]) {
    const key = this.breadcrumbKey();
    if (breadcrumbs.length === 1 || !key) {
      return breadcrumbs[0];
    }
    return breadcrumbs.find(breadcrumb => {
      return breadcrumb.key === key;
    }) || breadcrumbs[0];
  }

  logout() {
    this.router.navigate(['/login/logout']);
  }

  public toggleSidenav() {
    this.dashboardData.toggleSideNav();
  }

  constructor() {
    const route = this.route;
    this.actionsKey = this.route.snapshot.data ? this.route.snapshot.data.extensionsActionsKey : null;
    // Reactive breadcrumb key — re-resolves whenever the URL's
    // ?breadcrumbs= query param changes. Snapshot-only reads broke on
    // tab navigation that re-emits params, and on async query-param
    // arrival when the route resolves before the param lands. Seed
    // synchronously from snapshot so the initial render gets the key,
    // then subscribe reactively when queryParamMap is available.
    this.breadcrumbKey.set(route.snapshot?.queryParams?.[BREADCRUMB_URL_PARAM] || null);
    if (route.queryParamMap) {
      route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(qp => {
        this.breadcrumbKey.set(qp.get(BREADCRUMB_URL_PARAM) || null);
      });
    }

    // Publish the tabs and their header to the side navigation. Resolving the
    // links stays out of the effect's dependencies: only a new [tabs] value
    // publishes again.
    effect(() => {
      const tabs = this.tabs();
      if (tabs) {
        untracked(() => this.tabNavService.setTabs(tabs.map(tab => ({
          ...tab,
          link: tab.link === '-' ?
            TabNavService.TabsNoLinkValue :
            this.router.createUrlTree([tab.link], { relativeTo: this.route }).toString()
        }))));
      }
    });
    effect(() => {
      const header = this.tabsHeader();
      if (header) {
        this.tabNavService.setHeader(header);
      }
    });

    // A recently-visited record genuinely requires an entityId, name and
    // router link; only record entity favorites that carry all three.
    effect(() => {
      const favorite = this.shownFavorite();
      const entityId = favorite?.entityId;
      const metadata = favorite?.metadata;
      if (favorite && entityId && metadata) {
        untracked(() => this.recents.add({
          guid: favorite.guid,
          date: getTime(new Date()),
          entityType: favorite.entityType,
          endpointType: favorite.endpointType,
          entityId,
          name: metadata.name,
          routerLink: favorite.getLink() ?? undefined,
          prettyType: favorite.getPrettyTypeName(),
          endpointId: favorite.endpointId,
          metadata: { name: metadata.name },
        }));
      }
    });

    // The user menu shows the profile: fetch it once the menu is shown.
    effect(() => {
      if (!this.hideMenu() && !environment.hideUserMenu) {
        untracked(() => this.userProfileService.loadUserProfile());
      }
    });

    // A click outside the open panel closes it, and leaves focus where the
    // click put it. Listened for only while a panel is open, in the capture
    // phase, since list rows and the favorite star stop their clicks.
    effect(onCleanup => {
      if (!this.openMenu()) {
        return;
      }
      // Selecting text in the panel can end outside it, and the browser then
      // clicks the element around both: that click does not close the panel.
      // A keyboard click (detail 0) has no press of its own.
      let pressedInside = false;
      const onPress = (event: MouseEvent) => {
        pressedInside = this.inOpenMenu(event);
      };
      const onClick = (event: MouseEvent) => {
        const beganInside = pressedInside && event.detail > 0;
        pressedInside = false;
        if (!beganInside && !this.inOpenMenu(event)) {
          this.closeMenus();
        }
      };
      document.addEventListener('mousedown', onPress, true);
      document.addEventListener('click', onClick, true);
      onCleanup(() => {
        document.removeEventListener('mousedown', onPress, true);
        document.removeEventListener('click', onClick, true);
      });
    });

    // Must be enabled and the user must have permission
    const apiKeysPermission = this.cups.can(StratosCurrentUserPermissions.API_KEYS);
    this.canAPIKeys = computed(() => !this.endpointsService.disablePersistenceFeatures() && apiKeysPermission());

    const noLogout = this.currentUserPermissionsService.can(StratosCurrentUserPermissions.CAN_NOT_LOGOUT);
    this.canLogout = computed(() => !noLogout());
  }

  // Fetch fresh token envelope — called every time the token menu opens so
  // the user can't grab a stale/expired token from a cached observable. The
  // three derived observables share one HTTP call via shareReplay(1).
  private refreshTokenObservables() {
    const env$ = this.http
      .get<AuthTokenEnvelope>(`/api/${environment.proxyAPIVersion}/auth/token`)
      .pipe(shareReplay(1));

    this.authToken$ = env$.pipe(map(res => res.data?.auth_token ?? ''));
    this.refreshToken$ = env$.pipe(map(res => res.data?.refresh_token ?? ''));
    this.tokenExpiry$ = env$.pipe(
      map(res => res.data ? new Date(res.data.token_expiry * 1000) : null)
    );
  }

  // Copy a token value to the clipboard without ever rendering it in the DOM.
  // The token$ observable is resolved at click time and piped straight into
  // the browser clipboard API — no hidden <div>{{ token }}</div> buffer.
  async copyToken(token$: Observable<string>, label: string) {
    try {
      const value = await firstValueFrom(token$);
      if (!value) {
        this.snackBarService.show(`No ${label} available`, 'Close');
        return;
      }
      await navigator.clipboard.writeText(value);
      this.snackBarService.show(`${label} copied to clipboard`, 'Close');
    } catch {
      this.snackBarService.show(`Failed to copy ${label}`, 'Close');
    }
  }

  ngOnDestroy() {
    if (this.myPortal) {
      this.tabNavService.removePageHeader(this.myPortal);
    }
  }

  ngAfterViewInit() {
    this.myPortal = new TemplatePortal(this.pageHeaderTmpl(), this.viewContainerRef, {});
    this.tabNavService.addPageHeader(this.myPortal, this.order);
  }

  // Tailwind dropdown menu methods
  toggleHistoryMenu() {
    this.isHistoryMenuOpen.update(open => !open);
    if (this.isHistoryMenuOpen()) {
      this.isUserMenuOpen.set(false);
      this.isTokenMenuOpen.set(false);
    }
  }

  toggleUserMenu() {
    this.isUserMenuOpen.update(open => !open);
    if (this.isUserMenuOpen()) {
      this.isHistoryMenuOpen.set(false);
      this.isTokenMenuOpen.set(false);
    }
  }

  toggleTokenMenu() {
    this.isTokenMenuOpen.update(open => !open);
    if (this.isTokenMenuOpen()) {
      this.isHistoryMenuOpen.set(false);
      this.isUserMenuOpen.set(false);
      this.refreshTokenObservables();
    }
  }

  toggleDocumentationTarget() {
    this.branding.setDocumentationTarget(this.documentationTarget() === 'popup' ? 'tab' : 'popup');
  }

  // chosen: the link that was followed, which leaves the page with the panel.
  // A new page takes the focus itself; on the page already open it goes back
  // to the menu button, as on Escape (WCAG 2.4.3).
  closeUserMenu(chosen?: string) {
    this.isUserMenuOpen.set(false);
    if (chosen === this.router.url.split(/[?#]/)[0]) {
      document.getElementById('userMenu')?.focus();
    }
  }

  // Escape closes the open panel (user, token or history) and returns focus
  // to its button, as a disclosure does.
  @HostListener('document:keydown.escape')
  onEscape() {
    const open = this.openMenu();
    if (!open) {
      return;
    }
    this.closeMenus();
    // The header renders through a portal, outside this component's view.
    document.getElementById(open)?.focus();
  }

  // Whether the event is on the open panel or its button, whose own click
  // toggles the panel.
  private inOpenMenu(event: MouseEvent): boolean {
    const open = this.openMenu();
    return !!open && !!(event.target as HTMLElement).closest(`#${open}, #${open}Panel`);
  }

  private closeMenus() {
    this.closeUserMenu();
    this.closeTokenMenu();
    this.closeHistoryMenu();
  }

  closeHistoryMenu() {
    this.isHistoryMenuOpen.set(false);
  }

  // returnFocus: the chosen button leaves the page with the panel, so focus
  // goes back to the menu button, as on Escape.
  closeTokenMenu(returnFocus = false) {
    this.isTokenMenuOpen.set(false);
    if (returnFocus) {
      document.getElementById('tokenMenu')?.focus();
    }
  }

}
