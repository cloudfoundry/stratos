import { inject } from '@angular/core';
import { IHeaderBreadcrumbLink } from '@stratosui/core';

import { CloudFoundryService } from './data-services/cloud-foundry.service';

// Inner Cloud Foundry pages (org, space, app, quota...) start their trail with
// the endpoint; this leads it back to the endpoint list first. Only while
// there is a list: with one endpoint the list page opens that endpoint again.
export function cfListBreadcrumbLead(): (firstLink: string) => IHeaderBreadcrumbLink | null {
  const available = inject(CloudFoundryService).availableCFEndpoints;
  return firstLink => firstLink.startsWith('/cloud-foundry/') && available().length > 1
    ? { value: 'Cloud Foundry', routerLink: '/cloud-foundry' }
    : null;
}
