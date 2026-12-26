import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';

import { VulnerabilitiesPageComponent } from './features/vulnerabilities/vulnerabilities-page.component';

// The pages sit under this route. The menu entry shows while an endpoint
// of the vulnscan type is registered.
export const VULNSCAN_ROUTES: Routes = [
  {
    path: 'vulnscan',
    title: 'Vulnerabilities',
    children: [
      {
        path: '',
        component: VulnerabilitiesPageComponent,
        // The view and filters live in the URL query. Without this the
        // CustomReuseStrategy builds the page again on each change of
        // them: focus is lost and the scanners are asked anew.
        data: { reuseRoute: VulnerabilitiesPageComponent },
      },
    ],
    data: {
      stratosNavigation: {
        label: 'Vulnerabilities',
        matIcon: 'security',
        requiresEndpointType: 'vulnscan',
        // After Applications (20), before Marketplace (30)
        position: 25
      }
    },
  },
];

@NgModule({
  imports: [
    RouterModule.forChild(VULNSCAN_ROUTES),
  ],
})
export class VulnscanRoutingModule { }
