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

export interface PageHeaderNotice {
  message: string;
  serverity: InternalEventSeverity;
}
