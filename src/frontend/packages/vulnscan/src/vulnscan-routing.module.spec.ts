import { Routes } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { VulnerabilitiesPageComponent } from './features/vulnerabilities/vulnerabilities-page.component';
import { VULNSCAN_ROUTES } from './vulnscan-routing.module';

describe('vulnscan routes', () => {
  const route = VULNSCAN_ROUTES.find(r => r.path === 'vulnscan');

  // The menu entry shows once a vulnscan endpoint is registered, after
  // Applications.
  it('adds a Vulnerabilities menu entry that needs a vulnscan endpoint', () => {
    expect(route?.data?.['stratosNavigation']).toMatchObject({
      label: 'Vulnerabilities',
      matIcon: 'security',
      requiresEndpointType: 'vulnscan',
    });
  });

  it('shows the Vulnerabilities page at /vulnscan, loaded on demand, and keeps it while only its query changes', async () => {
    const [page] = await (route?.loadChildren?.() as Promise<Routes>);
    expect(page).toMatchObject({ path: '', component: VulnerabilitiesPageComponent, data: { reuseRoute: VulnerabilitiesPageComponent } });
  });

  it('sits after Applications and before Marketplace', () => {
    const position = route?.data?.['stratosNavigation'].position;
    expect(position).toBeGreaterThan(20);
    expect(position).toBeLessThan(30);
  });
});
