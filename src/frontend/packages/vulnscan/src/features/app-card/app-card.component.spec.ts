import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { EndpointsService, getAppSummaryCardsFromExtensions } from '@stratosui/core';
import { HostError } from '@stratosui/vulnscan-core';
import { describe, expect, it, vi } from 'vitest';

import { FakeCall, FakeHost, foundation } from '../../../../vulnscan-core/testing/fake-host';
import { droplet, endpointsWith, scannedApp } from '../../../testing/app-fixtures';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { AppCardComponent } from './app-card.component';

async function render(answer: (call: FakeCall) => unknown, scanner = true) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: VULNSCAN_HOST, useValue: new FakeHost(answer, { served: [foundation('a')], unserved: 0 }) },
      { provide: EndpointsService, useValue: endpointsWith(scanner) },
    ],
  });
  const fixture = TestBed.createComponent(AppCardComponent);
  fixture.componentRef.setInput('cfGuid', 'a');
  fixture.componentRef.setInput('appGuid', 'app-1');
  await fixture.whenStable();
  return { html: fixture.nativeElement as HTMLElement, card: fixture.componentInstance };
}

describe('the app Summary card', () => {
  it('links to the tab', async () => {
    const { html } = await render(() => scannedApp({ running: [droplet('d1', { HIGH: 2 })] }));

    await vi.waitFor(() => expect(html.textContent).toContain('HIGH\u00a02'));
    const link = html.querySelector('[data-test="tab-link"]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/applications/a/app-1/vulnerabilities');
    const last = html.querySelector('[data-test="last-scan"]')!.textContent!.replace(/\s+/g, ' ').trim();
    expect(last).toMatch(/^Last successful scan: Dec 1, 2026/);
    // The findings themselves are on the tab only.
    expect(html.querySelector('app-vulnscan-by-app-view, table')).toBeNull();
  });

  // The scanner gives no date then: it dates the droplets the app runs.
  it('says whose last scan it is, also when there is none', async () => {
    const { html } = await render(() => scannedApp({ running: [], deployable: [droplet('d2', { HIGH: 1 })], last_success: null }));

    await vi.waitFor(() => expect(html.querySelector('[data-test="last-scan"]')?.textContent!.replace(/\s+/g, ' ').trim())
      .toBe('Last successful scan: none'));
    expect(html.querySelector('[data-test="of"]')!.textContent).toBe('Current droplet');
  });

  // The same words as on the tab.
  it.each([
    ['not known, the current droplet is not fully scanned', [droplet('d1', {}, { scan_state: 'pending' })]],
    ['HIGH\u00a02, not every current droplet is fully scanned', [droplet('d1', { HIGH: 2 }), droplet('d2', {}, { scan_state: 'failed' })]],
    ['not known, the app has no current droplet', []],
    ['none', [droplet('d1', {})]],
  ])('says "%s"', async (text, running) => {
    const { html } = await render(() => scannedApp({ running }));

    await vi.waitFor(() => expect(html.querySelector('[data-test="counts"]')?.textContent).toBe(`Findings by severity: ${text}`));
  });

  it('renders nothing without a scanner', async () => {
    const { html, card } = await render(() => scannedApp(), false);

    await vi.waitFor(() => expect(card.scan()).toEqual({ state: 'hidden' }));
    expect(html.textContent!.trim()).toBe('');
  });

  // Its place on the Summary tab is there by then, and would be empty.
  it('says that there is nothing to see for an app the scanner does not know or may not show', async () => {
    const { html } = await render(() => {
      throw new HostError(404, null, 'not found');
    });

    await vi.waitFor(() => expect(html.querySelector('[data-test="unseen"]')?.textContent)
      .toBe('The scanner has no results for this app that you may see'));
    expect(html.querySelector('[role="group"] h2')!.textContent).toBe('Vulnerabilities');
    expect(html.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows the reconnect text when the session is refused', async () => {
    const { html } = await render(() => {
      throw new HostError(403, 'refused', 'refused');
    });

    await vi.waitFor(() => expect(html.textContent).toContain('refused: the scanner did not accept your session for CF a, try reconnecting it'));
  });

  it.each([
    [429, 'rate limited', 'CF a: its results for this app could not be read. The scanner is asked too often, try again shortly'],
    [200, 'no JSON', 'CF a: its results for this app could not be read'],
  ])('says what the tab says when the scanner answers %i with what it cannot show', async (status, message, line) => {
    const { html } = await render(() => {
      throw new HostError(status, null, message);
    });

    await vi.waitFor(() => expect(html.querySelector('[data-test="failed"]')?.textContent).toBe(line));
  });

  it('is left out, not failed, when listing the foundations fails', async () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: VULNSCAN_HOST,
          useValue: new (class extends FakeHost {
            override async foundations(): Promise<never> {
              throw new HostError(502, null, 'no');
            }
          })(() => scannedApp()),
        },
        { provide: EndpointsService, useValue: endpointsWith(true) },
      ],
    });
    const card = getAppSummaryCardsFromExtensions().find(c => c.component === AppCardComponent)!;
    const seen: boolean[] = [];
    const sub = TestBed.runInInjectionContext(() => card.hidden!('a', 'app-1')).subscribe({ next: v => seen.push(v), error: e => seen.push(e) });
    TestBed.tick();
    await vi.waitFor(() => expect(seen).toEqual([true]));
    sub.unsubscribe();
  });
});
