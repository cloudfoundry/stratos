import { Routes } from '@angular/router';

import { OrgSummaryPageComponent } from '../org-summary/org-summary-page.component';
import { UnreadPageComponent } from '../unread/unread-page.component';
import { VulnerabilitiesPageComponent } from './vulnerabilities-page.component';

export const VULNERABILITIES_ROUTES: Routes = [
  {
    path: '',
    component: VulnerabilitiesPageComponent,
    // The view and filters live in the URL query. Without this the
    // CustomReuseStrategy builds the page again on each change of
    // them: focus is lost and the scanners are asked anew.
    data: { reuseRoute: VulnerabilitiesPageComponent },
  },
  {
    path: 'orgs',
    title: 'Org vulnerabilities',
    component: OrgSummaryPageComponent,
    data: { reuseRoute: OrgSummaryPageComponent },
  },
  { path: 'unread', title: 'Programs that could not be read', component: UnreadPageComponent },
];
