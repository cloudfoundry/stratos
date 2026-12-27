import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';

// The pages sit under this route. The menu entry shows while an endpoint
// of the vulnscan type is registered.
export const VULNSCAN_ROUTES: Routes = [
  {
    path: 'vulnscan',
    title: 'Vulnerabilities',
    loadChildren: () => import('./features/vulnerabilities/vulnerabilities.routes').then(m => m.VULNERABILITIES_ROUTES),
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
