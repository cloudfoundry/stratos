import { UrlTree } from '@angular/router';

export interface IBreadcrumbLink {
  value: string;
  // A UrlTree keeps a page's query string, which a string link would encode.
  routerLink?: string | UrlTree;
  // Run in place of following routerLink on a plain click; opening the link
  // in a new tab or window still uses its address.
  action?: () => void;
}

export interface IBreadcrumb {
  key?: string;
  breadcrumbs: IBreadcrumbLink[];
}

export const BREADCRUMB_URL_PARAM = 'breadcrumbs';
