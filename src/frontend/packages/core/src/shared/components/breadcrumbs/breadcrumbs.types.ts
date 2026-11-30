import { UrlTree } from '@angular/router';

export interface IBreadcrumbLink {
  value: string;
  // A UrlTree keeps a page's query string, which a string link would encode.
  routerLink?: string | UrlTree;
}

export interface IBreadcrumb {
  key?: string;
  breadcrumbs: IBreadcrumbLink[];
}

export const BREADCRUMB_URL_PARAM = 'breadcrumbs';
