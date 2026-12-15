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

  it('shows the Vulnerabilities page at /vulnscan', () => {
    expect(route?.children?.find(c => c.path === '')?.component).toBe(VulnerabilitiesPageComponent);
  });

  it('keeps the page while only its query changes', () => {
    expect(route?.children?.find(c => c.path === '')?.data?.['reuseRoute']).toBe(VulnerabilitiesPageComponent);
  });

  it('sits after Applications and before Marketplace', () => {
    const position = route?.data?.['stratosNavigation'].position;
    expect(position).toBeGreaterThan(20);
    expect(position).toBeLessThan(30);
  });
});
