import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { APP_GUID, CF_GUID, EndpointsService } from '@stratosui/core';
import { Coverage, HostError } from '@stratosui/vulnscan-core';
import { describe, expect, it, vi } from 'vitest';

import { FakeCall, FakeHost, foundation } from '../../../../vulnscan-core/testing/fake-host';
import { droplet, endpointsWith, scannedApp } from '../../../testing/app-fixtures';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { AppTabComponent } from './app-tab.component';
import { AppDroplet, appHidden } from './app-scan.service';

type Answer = (call: FakeCall) => unknown;

function setup(answer: Answer, opts: { scanner?: boolean; served?: boolean } = {}) {
  const host = new FakeHost(answer, { served: opts.served === false ? [] : [foundation('a')], unserved: 0 });
  TestBed.configureTestingModule({
    providers: [
      { provide: VULNSCAN_HOST, useValue: host },
      { provide: EndpointsService, useValue: endpointsWith(opts.scanner !== false) },
      { provide: CF_GUID, useValue: 'a' },
      { provide: APP_GUID, useValue: 'app-1' },
    ],
  });
  return host;
}

const text = (el: HTMLElement) => el.textContent!.replace(/\s+/g, ' ').trim();

async function render() {
  const fixture = TestBed.createComponent(AppTabComponent);
  await fixture.whenStable();
  await vi.waitFor(async () => {
    await fixture.whenStable();
    // The first reads are over: no status says otherwise.
    expect(Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('[role="status"]')).map(text).join('')).toBe('');
  });
  return fixture;
}

/** The last value `appHidden` gives for the CF's app route. */
async function hiddenFor(cf: string): Promise<boolean> {
  const route = { snapshot: { params: { endpointId: cf, id: 'app-1' } } } as unknown as ActivatedRoute;
  const seen: boolean[] = [];
  const sub = TestBed.runInInjectionContext(() => appHidden(route)).subscribe(v => seen.push(v));
  TestBed.tick();
  await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
  sub.unsubscribe();
  return seen.at(-1)!;
}

describe('the app Vulnerabilities tab', () => {
  it('hidden without a registered scanner', async () => {
    const host = setup(() => scannedApp(), { scanner: false });

    expect(await hiddenFor('a')).toBe(true);
    expect(host.calls).toEqual([]);
  });

  it("hidden when the app's CF is not served", async () => {
    setup(() => scannedApp(), { served: false });

    expect(await hiddenFor('a')).toBe(true);
  });

  it.each([401, 502, 500])('hidden, not an error, when listing the foundations fails with %i', async status => {
    setup(() => scannedApp());
    TestBed.overrideProvider(VULNSCAN_HOST, {
      useValue: new (class extends FakeHost {
        override async foundations(): Promise<never> {
          throw new HostError(status, null, 'no');
        }
      })(() => scannedApp()),
    });

    expect(await hiddenFor('a')).toBe(true);
  });

  it("shown when a scanner serves the app's CF", async () => {
    setup(() => scannedApp());

    expect(await hiddenFor('a')).toBe(false);
  });

  it('shows the counts of the current droplets', async () => {
    const host = setup(call => {
      if (call.path.startsWith('/v1/apps/app-1/history')) {
        return { app_guid: 'app-1', cf: '', deployments: [], droplets: [], last_complete_pass: null, next_cursor: '', results: [] };
      }
      return scannedApp({
        running: [droplet('d1', { CRITICAL: 1, HIGH: 2 }), droplet('d2', { HIGH: 1, LOW: 4 })],
        deployable: [droplet('d3', { MEDIUM: 9 }, { scan_state: 'pending' })],
      });
    });

    const fixture = await render();
    const html = fixture.nativeElement as HTMLElement;

    expect(text(html.querySelector('[data-test="counts"]') as HTMLElement)).toContain('CRITICAL 1, HIGH 3, LOW 4');
    // Two only while a deployment moves the app from one to the other.
    expect(text(html.querySelector('#vulnscan-app-running') as HTMLElement)).toBe('Current droplets');
    expect(text(html.querySelector('[data-test="last-scan"]') as HTMLElement)).toContain('Dec 1, 2026');
    expect(text(html.querySelector('[data-test="scan-state"]') as HTMLElement)).toContain('scanned');
    expect(text(html.querySelector('[data-test="deployable"]') as HTMLElement)).toContain('d3: pending, MEDIUM 9');
    const first = host.calls[0];
    expect(first).toMatchObject({ id: 'a', method: 'GET', path: '/v1/apps/app-1?cf=https%3A%2F%2Fapi.a.example.com' });
  });

  it('reads the history a page at a time by cursor', async () => {
    const result = (id: number) => ({
      by_severity: { HIGH: 1 }, droplet_guid: 'd1', engine: 'grype', findings: 1, found_at: '2026-12-01T10:00:00Z', id,
      last_checked_at: null, recent_checks: [], removed_at: null, removed_reason: '' as const, unchanged_checks: 0,
    });
    const host = setup(call => {
      if (call.path.startsWith('/v1/apps/app-1/history')) {
        const more = call.path.includes('cursor=c1');
        return {
          app_guid: 'app-1', cf: '', deployments: [], droplets: [], last_complete_pass: null,
          next_cursor: more ? '' : 'c1', results: [result(more ? 2 : 1)],
        };
      }
      return scannedApp();
    });

    const fixture = await render();
    const html = fixture.nativeElement as HTMLElement;
    expect(html.querySelectorAll('[data-test="history"] li').length).toBe(1);

    (html.querySelector('[data-test="more-history"]') as HTMLButtonElement).click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(html.querySelectorAll('[data-test="history"] li').length).toBe(2);
    });
    expect(html.querySelector('[data-test="more-history"]')).toBeNull();
    expect(host.calls.at(-1)!.path).toContain('cursor=c1');
  });

  // A button that goes while its page is read would leave the keyboard at
  // the top of the console after each press (WCAG 2.4.3).
  it('keeps focus in the history while older results are read, and when there are no more', async () => {
    const asks: (() => void)[] = [];
    const ok = (n: number, next: string) => ({
      next_cursor: next, results: [{
        by_severity: { HIGH: 1 }, droplet_guid: 'd1', engine: 'grype', findings: 1, found_at: '2026-12-01T10:00:00Z', id: n,
        last_checked_at: null, recent_checks: [], removed_at: null, removed_reason: '', unchanged_checks: 0,
      }],
    });
    const pages: Record<string, () => unknown> = {
      c1: () => { throw new HostError(429, null, 'rate limited'); },
      c2: () => ok(2, 'c3'),
      c3: () => ok(3, ''),
    };
    let cursor = 'c1';
    const host = setup(call => {
      if (!call.path.startsWith('/v1/apps/app-1/history')) {
        return scannedApp();
      }
      if (!call.path.includes('cursor=')) {
        return ok(1, 'c1');
      }
      const answer = pages[cursor];
      return new Promise<void>(resolve => asks.push(resolve)).then(answer);
    });
    const fixture = await render();
    const html = fixture.nativeElement as HTMLElement;
    document.body.append(html);
    const more = () => html.querySelector<HTMLButtonElement>('[data-test="more-history"]');
    const list = html.querySelector<HTMLElement>('[data-test="history"]')!;
    const status = html.querySelector<HTMLElement>('[data-test="history-reading"]')!;
    const button = more()!;
    button.focus();

    for (const [i, next] of ['c2', 'c3', ''].entries()) {
      button.click();
      await vi.waitFor(() => expect(text(status)).toBe('Reading the history…'));
      expect(asks).toHaveLength(i + 1);
      expect(more()).toBe(button);
      expect([button.getAttribute('aria-disabled'), button.disabled]).toEqual(['true', false]);
      expect(document.activeElement).toBe(button);
      // Off: a second press asks nothing.
      const calls = host.calls.length;
      button.click();
      expect(host.calls).toHaveLength(calls);

      asks[i]();
      await vi.waitFor(() => expect(text(status)).toBe(''));
      await fixture.whenStable();
      expect(status.isConnected).toBe(true);
      expect(status.getAttribute('role')).toBe('status');
      cursor = next;
      if (next) {
        expect(button.getAttribute('aria-disabled')).toBeNull();
        expect(document.activeElement).toBe(button);
      }
    }

    expect(more()).toBeNull();
    expect(document.activeElement).toBe(list);
    expect(list.getAttribute('tabindex')).toBe('-1');
    expect(html.querySelector(`#${list.getAttribute('aria-labelledby')}`)!.textContent).toBe('History');
    expect(list.querySelectorAll('li')).toHaveLength(3);
    html.remove();
  });

  it('leaves focus alone when the last page of the history comes while it is elsewhere', async () => {
    const setPage = (next: string) => ({ next_cursor: next, results: [] });
    setup(call => (call.path.startsWith('/v1/apps/app-1/history') ? setPage(call.path.includes('cursor=') ? '' : 'c1') : scannedApp()));
    const fixture = await render();
    const html = fixture.nativeElement as HTMLElement;
    document.body.append(html);
    (document.activeElement as HTMLElement | null)?.blur();
    html.querySelector<HTMLButtonElement>('[data-test="more-history"]')!.click();
    await vi.waitFor(() => expect(html.querySelector('[data-test="more-history"]')).toBeNull());
    expect(document.activeElement).toBe(document.body);
    html.remove();
  });

  it('refused shows reconnect text', async () => {
    setup(() => {
      throw new HostError(401, 'refused', 'refused');
    });

    const fixture = await render();

    expect(text(fixture.nativeElement.querySelector('[data-test="failed"]'))).toBe('refused: the scanner did not accept your session for CF a, try reconnecting it');
  });

  const fail = (status: number, coverage: Coverage | null, message: string) => (): never => {
    throw new HostError(status, coverage, message);
  };
  /** What the scanner does, its answer, and the line for it. */
  type Failing = [name: string, answer: Answer, line: string];
  const refusals = (lacking: string): Failing[] => [
    ['asks for a pause', fail(429, null, 'rate limited'), `CF a: ${lacking}. The scanner is asked too often, try again shortly`],
    ['does not accept the request', fail(400, null, 'bad request'), `CF a: ${lacking}. Request not accepted: bad request`],
    ['answers with another error', fail(413, null, 'too large'), `CF a: ${lacking}. The answer could not be used`],
  ];

  it.each<Failing>([
    ...refusals('its results for this app could not be read'),
    // A scanner of another version can leave a list out.
    ['leaves out the running droplets', () => scannedApp({ running: null } as never), 'CF a: its results for this app could not be read'],
    ['leaves out the deployable droplets', () => scannedApp({ deployable: null } as never), 'CF a: its results for this app could not be read'],
    ['answers with nothing', () => null, 'CF a: its results for this app could not be read'],
    ['cannot be reached', fail(502, 'unreachable', 'down'), 'CF a: unreachable'],
  ])('says what is missing when the scanner %s', async (_name, answer, line) => {
    setup(answer);

    const fixture = await render();

    expect(text(fixture.nativeElement.querySelector('[data-test="failed"]'))).toBe(line);
  });

  it('counts a droplet or result without severity counts as none', async () => {
    const without = { by_severity: null } as unknown as Partial<AppDroplet>;
    setup(call => (call.path.startsWith('/v1/apps/app-1/history')
      ? {
        next_cursor: '', results: [{
          by_severity: null, droplet_guid: 'd1', engine: 'grype', findings: 0, found_at: '2026-12-01T10:00:00Z', id: 1,
          last_checked_at: null, recent_checks: [], removed_at: null, removed_reason: '', unchanged_checks: 0,
        }],
      }
      : scannedApp({ running: [droplet('d1', {}, without), droplet('d2', { HIGH: 1 })], deployable: [droplet('d3', {}, without)] })));

    const fixture = await render();
    const html = fixture.nativeElement as HTMLElement;

    expect(text(html.querySelector('[data-test="counts"]') as HTMLElement)).toBe('Findings by severity: HIGH 1');
    expect(text(html.querySelector('[data-test="running"]') as HTMLElement)).toContain('d1: scanned, none');
    expect(text(html.querySelector('[data-test="deployable"]') as HTMLElement)).toBe('d3: scanned, none');
    expect(text(html.querySelector('[data-test="history"]') as HTMLElement)).toContain('0 findings: none');
  });

  // The CF has just given the results above it, so it is not out of reach.
  it.each<Failing>([
    ...refusals('its history could not be read'),
    ['has no list of results', () => ({ next_cursor: '', results: null }), 'CF a: its history could not be read'],
    ['is nothing', () => null, 'CF a: its history could not be read'],
    ['cannot be reached', fail(502, 'unreachable', 'down'), 'CF a: its history could not be read'],
    ['is refused', fail(401, 'refused', 'no'), 'CF a: its history could not be read. The scanner did not accept your session for CF a, try reconnecting it'],
    ['finds no connection', fail(409, 'not_connected', 'no'), 'CF a: its history could not be read. Not connected, connect it on the Endpoints page'],
    ['finds no scanner', fail(404, 'not_served', 'no'), 'CF a: its history could not be read. No scanner serves it'],
  ])('says what is missing when the history (%s) fails', async (_name, answer, line) => {
    setup(call => (call.path.startsWith('/v1/apps/app-1/history') ? answer(call) : scannedApp()));

    const fixture = await render();

    expect(text(fixture.nativeElement.querySelector('[data-test="history-failed"]'))).toBe(line);
    expect(fixture.nativeElement.querySelector('[data-test="failed"]')).toBeNull();
  });

  it('says so when the scanner has nothing the viewer may see', async () => {
    setup(() => {
      throw new HostError(404, null, 'not found');
    });

    const fixture = await render();

    expect(text(fixture.nativeElement.querySelector('[data-test="unseen"]'))).toBe('The scanner has no results for this app that you may see');
    expect(fixture.nativeElement.querySelector('[data-test="failed"]')).toBeNull();
  });
});
