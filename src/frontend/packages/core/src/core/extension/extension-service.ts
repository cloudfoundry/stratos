import { HttpClient } from '@angular/common/http';
import { inject, Injectable, InjectionToken, ModuleWithProviders, NgModule, Type } from '@angular/core';
import { ActivatedRoute, ResolveFn, Route, Router } from '@angular/router';
import { Observable } from 'rxjs';

import { IPageSideNavTab } from '../../features/dashboard/page-side-nav/page-side-nav.component';
import { tabTitle } from '../../title-strategy';
import { CurrentUserPermissionsService } from '../permissions/current-user-permissions.service';

export const extensionsActionRouteKey = 'extensionsActionsKey';

// The different types of Tab
export enum StratosTabType {
  Application = 'appTabs',
  CloudFoundry = 'cfTabs',
  CloudFoundryOrg = 'cfOrgTabs',
  CloudFoundrySpace = 'cfSpaceTabs'
}

export interface StratosTabMetadata {
  label: string;
  // null is the no-link sentinel (TabNavService.TabsNoLinkValue) assigned to
  // tabs declared with '-' as their link; such tabs are filtered out before
  // any router navigation reads the link. Decorator-registered extension tabs
  // always supply a real string link (see StratosTabMetadataConfig).
  link: string | null;
  icon?: string;
  iconFont?: string;
  hidden?: (
    activatedRoute: ActivatedRoute,
    cups: CurrentUserPermissionsService,
    http: HttpClient
  ) => Observable<boolean>;
}

export interface StratosTabMetadataConfig extends StratosTabMetadata {
  // Decorator-registered tabs always carry a concrete route path.
  link: string;
  type: StratosTabType;
}

// The different types of Action
export enum StratosActionType {
  Applications = 'appsActions',
  Application = 'appActions',
  CloudFoundry = 'cfActions',
  CloudFoundryOrg = 'cfOrgActions',
  CloudFoundrySpace = 'cfSpaceActions',
  Endpoints = 'endpointsActions'
}

export interface StratosActionMetadata {
  type: StratosActionType;
  label?: string;
  link: string;
  icon: string;
  iconFont?: string;
  visible$?: Observable<boolean>;
}

export type StratosRouteType = StratosTabType | StratosActionType;

export interface StratosExtensionRoutes {
  path: string;
  title?: ResolveFn<string>;
  component: any;
}

// Stores the extension metadata as defined by the decorators
const extensionMetadata: {
  loginComponent: any | null;
  extensionRoutes: { [key: string]: StratosExtensionRoutes[] };
  tabs: { [key: string]: IPageSideNavTab[] };
  actions: { [key: string]: StratosActionMetadata[] };
  appSummaryCards: StratosAppSummaryCardMetadata[];
} = {
  loginComponent: null,
  extensionRoutes: {},
  tabs: {},
  actions: {},
  appSummaryCards: [],
};

/**
 * Decorator for a Tab extension
 */
export function StratosTab(props: StratosTabMetadataConfig) {
  return (target: any) => addExtensionTab(props.type, target, props);
}

/**
 * Decorator for an Action extension
 */
export function StratosAction(props: StratosActionMetadata) {
  return (target: any) => addExtensionAction(props.type, target, props);
}

/**
 * What an extension says of its Summary tab card. The card is given the
 * app's `cfGuid` and `appGuid` as inputs.
 */
export interface StratosAppSummaryCardConfig {
  /**
   * True while the card has nothing to show (the stream is read in an
   * injection context). The tab leaves the card's place out until this
   * says false; without it the card is always shown.
   */
  hidden?: (cfGuid: string, appGuid: string) => Observable<boolean>;
}

export interface StratosAppSummaryCardMetadata extends StratosAppSummaryCardConfig {
  component: Type<unknown>;
}

/**
 * Decorator for a card on the application Summary tab, shown after the
 * built-in cards.
 */
export function StratosAppSummaryCard(config: StratosAppSummaryCardConfig = {}) {
  return (target: Type<unknown>) => {
    extensionMetadata.appSummaryCards.push({ ...config, component: target });
  };
}

export function StratosLoginComponent() {
  return (target: any) => extensionMetadata.loginComponent = target;
}

function addExtensionTab(tab: StratosTabType, target: any, props: StratosTabMetadataConfig) {
  if (!extensionMetadata.tabs[tab]) {
    extensionMetadata.tabs[tab] = [];
  }
  if (!extensionMetadata.extensionRoutes[tab]) {
    extensionMetadata.extensionRoutes[tab] = [];
  }

  extensionMetadata.extensionRoutes[tab].push({
    path: props.link,
    title: tabTitle(props.label),
    component: target
  });
  extensionMetadata.tabs[tab].push({
    ...props
  });
}

function addExtensionAction(action: StratosActionType, target: any, props: StratosActionMetadata) {
  if (!extensionMetadata.actions[action]) {
    extensionMetadata.actions[action] = [];
    extensionMetadata.extensionRoutes[action] = [];
  }
  extensionMetadata.extensionRoutes[action].push({
    path: props.link,
    component: target
  });
  extensionMetadata.actions[action].push(props);
}

// Empty module used to support the registration of Extension Components
@NgModule()
export class ExtEmptyModule { }

// Injectable Extension Service
@Injectable({
  providedIn: 'root',
})
export class ExtensionService {

  public metadata = extensionMetadata;
  private router = inject(Router);

  // Declare extensions - this is a trick to ensure the Angular Build Optimiser does not
  // optimize out any extension components
  public static declare(_components: any[]): ModuleWithProviders<ExtEmptyModule> {
    return {
      ngModule: ExtEmptyModule
    };
  }

  /**
   * Initialize the extensions - to be invoked in the AppModule
   */
  public init() {
    this.applyRoutesFromExtensions(this.router);
  }

  /**
   * Apply route configuration
   */
  private applyRoutesFromExtensions(router: Router) {
    const routeConfig = [...router.config];

    // Find the route that has the 'about' page as a child - this is the dashboard base
    const dashboardRoute = routeConfig.find(r => {
      if (r.path === '' && !!r.component && r.children) {
        return !!r.children.find(c => c.path === 'about');
      } else {
        return false;
      }
    });

    let needsReset = false;
    if (dashboardRoute) {
      // Move any stratos extension routes under the dashboard base route
      while (this.moveExtensionRoute(routeConfig, dashboardRoute)) { /* intentionally empty */ }
      needsReset = true;
    }

    if (extensionMetadata.loginComponent) {
      // Override the component used for the login route
      const loginRouteRoot = routeConfig.find(r => r.path === 'login') || { children: [] };
      const loginRoute = (loginRouteRoot.children || []).find(c => c.path === '');
      if (loginRoute) {
        loginRoute.component = extensionMetadata.loginComponent;
        needsReset = true;
      }
    }

    if (needsReset) {
      router.resetConfig(routeConfig);
    }
  }

  private moveExtensionRoute(routeConfig: Route[], dashboardRoute: Route): boolean {
    const index = routeConfig.findIndex(r => !!r.data && (!!r.data.stratosNavigation || r.data.stratosNavigationPage));
    if (index >= 0) {
      const removed = routeConfig.splice(index, 1);
      dashboardRoute.children = (dashboardRoute.children || []).concat(removed);
    }
    return index >= 0;
  }
}

// Helpers to access Extension metadata (without using the injectable Extension Service)

export function getRoutesFromExtensions(routeType: StratosRouteType): StratosExtensionRoutes[] {
  return extensionMetadata.extensionRoutes[routeType] || [];
}

export function getTabsFromExtensions(tabType: StratosTabType): IPageSideNavTab[] {
  return extensionMetadata.tabs[tabType] || [];
}

export function getActionsFromExtensions(actionType: StratosActionType): StratosActionMetadata[] {
  return extensionMetadata.actions[actionType] || [];
}

export function getAppSummaryCardsFromExtensions(): StratosAppSummaryCardMetadata[] {
  return extensionMetadata.appSummaryCards;
}

/** The cards the Summary tab adds; a spec provides its own. */
export const APP_SUMMARY_CARDS = new InjectionToken<StratosAppSummaryCardMetadata[]>('APP_SUMMARY_CARDS', {
  providedIn: 'root',
  factory: () => getAppSummaryCardsFromExtensions(),
});
