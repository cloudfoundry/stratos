import { InjectionToken } from '@angular/core';
import { InternalEventSeverity } from '@stratosui/store';

export interface IHeaderBreadcrumbLink {
  value: string;
  routerLink?: string;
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
