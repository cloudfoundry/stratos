import { InjectionToken } from '@angular/core';
import { UrlTree } from '@angular/router';
import { InternalEventSeverity } from '@stratosui/store';

export interface IHeaderBreadcrumbLink {
  value: string;
  // A UrlTree keeps a page's query string, which a string link would encode.
  routerLink?: string | UrlTree;
  // Run in place of following routerLink on a plain click; opening the link
  // in a new tab or window still uses its address.
  action?: () => void;
}

export interface IHeaderBreadcrumb {
  key?: string;
  breadcrumbs: IHeaderBreadcrumbLink[];
}

export const BREADCRUMB_URL_PARAM = 'breadcrumbs';
// The ?breadcrumbs= value of a link on the Home page: the page it opens
// shows a breadcrumb back to Home.
export const HOME_BREADCRUMB_KEY = 'home';

// A breadcrumb a package puts in front of a page's trail, chosen by the
// trail's first link (null: none). Cloud Foundry gives inner pages a lead
// to the endpoint list.
export const BREADCRUMB_LEAD = new InjectionToken<(firstLink: string) => IHeaderBreadcrumbLink | null>('BREADCRUMB_LEAD');

export interface PageHeaderNotice {
  message: string;
  serverity: InternalEventSeverity;
}
