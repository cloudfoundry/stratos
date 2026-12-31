import { ChangeDetectorRef, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { APP_GUID, AuthSignalService, CF_GUID, EndpointsService } from '@stratosui/core';
import { Coverage, HostError, QueryBody, Row, UnreadPrograms } from '@stratosui/vulnscan-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FakeCall, FakeHost, foundation, pagedFindings } from '../../../../vulnscan-core/testing/fake-host';
import { droplet, endpointsWith, scannedApp } from '../../../testing/app-fixtures';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { ByAppViewComponent } from '../vulnerabilities/by-app-view.component';
import { NO_FILTERS } from '../vulnerabilities/filters';
import { AppTabComponent } from './app-tab.component';
import { AppDroplet, appHidden } from './app-scan.service';

type Answer = (call: FakeCall) => unknown;

/** The scanner's answer with all the findings in one page. */
const findings = (...rows: Row[]) => ({ rows, next: '', scope: 'visible', total: rows.length });

/** The scanner's answer with the droplets that have a program it could not read. */
const unread = (droplets: string[]): UnreadPrograms => ({
  cf: 'https://api.a.example.com', total: droplets.length,
  droplets: droplets.map(droplet_guid => ({ app_guid: 'app-1', app_name: 'my app', org_guid: 'o', org_name: 'org', space_guid: 's', space_name: 'space', droplet_guid, programs: [], programs_total: 1 })),
});

interface SetupOptions {
  scanner?: boolean;
  served?: boolean;
  /** The answer to the list of the findings: none, unless said otherwise. */
  found?: Answer;
  /** The answer to the droplets with a program that could not be read: none, unless said otherwise. */
  unread?: Answer;
  /** What the operator set, as the session gives it. */
  session?: { listMaxSize?: number; listAllowLoadMaxed?: boolean };
}

function setup(answer: Answer, opts: SetupOptions = {}) {
  const found = opts.found ?? (() => findings());
  const programs = opts.unread ?? (() => unread([]));
  const host = new FakeHost(call => (call.path === '/v1/findings' ? found(call) : call.path.endsWith('/unread-programs') ? programs(call) : answer(call)), { served: opts.served === false ? [] : [foundation('a')], unserved: 0 });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthSignalService, useValue: { sessionData: signal({ config: opts.session ?? {} }) } },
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
    // The first reads are over: no status says otherwise. Those of the list say how it is sorted.
    const statuses = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('[role="status"]'));
    expect(statuses.filter(e => !e.matches('[data-test="unread"]') && !e.closest('app-vulnscan-by-app-view')).map(text).join('')).toBe('');
    expect(fixture.nativeElement.querySelector('app-vulnscan-by-app-view [data-test="loading"]')).toBeNull();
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
  afterEach(() => localStorage.clear());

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

  const none = { next_cursor: '', results: [] };
  // Beside a droplet that was not scanned, "none" would pass for an all-clear.
  it.each<[string, AppDroplet[], string]>([
    ['is pending', [droplet('d1', {}, { scan_state: 'pending' })], 'not known, the current droplet is not fully scanned'],
    ['is not supported', [droplet('d1', {}, { scan_state: 'unsupported' })], 'not known, the current droplet is not fully scanned'],
    ['has no counts and a new state', [droplet('d1', {}, { scan_state: 'a new state', by_severity: null } as never)], 'not known, the current droplet is not fully scanned'],
    ['failed, with counts of before', [droplet('d1', { HIGH: 2 }, { scan_state: 'failed' })], 'HIGH 2, the current droplet is not fully scanned'],
    ['is one of two, and the other is scanned', [droplet('d1', {}), droplet('d2', {}, { scan_state: 'pending' })], 'not known, not every current droplet is fully scanned'],
    ['is one of two, and the other has counts', [droplet('d1', { LOW: 1 }), droplet('d2', {}, { scan_state: 'failed' })], 'LOW 1, not every current droplet is fully scanned'],
    ['is scanned', [droplet('d1', {})], 'none'],
    ['is stale', [droplet('d1', {}, { scan_state: 'stale' }), droplet('d2', {})], 'none'],
    ['is not there', [], 'not known, the app has no current droplet'],
  ])('says what is known of the counts when the current droplet %s', async (_name, running, counts) => {
    setup(call => (call.path.includes('/history') ? none : scannedApp({ running })));
    const html = (await render()).nativeElement as HTMLElement;
    expect(text(html.querySelector('[data-test="counts"]')!)).toBe(`Findings by severity: ${counts}`);
  });

  it('says of each droplet that is not scanned that its counts are not known', async () => {
    setup(call => (call.path.includes('/history') ? none : scannedApp({
      running: [droplet('d1', {}, { scan_state: 'failed', scan_reason: 'too large' })], deployable: [droplet('d2', {}, { scan_state: 'pending' }), droplet('d3', {})],
    })));
    const html = (await render()).nativeElement as HTMLElement;
    expect(Array.from(html.querySelectorAll<HTMLElement>('[data-test="running"] li, [data-test="deployable"] li'), text)).toEqual(['d1: failed, too large, not known', 'd2: pending, not known', 'd3: scanned, none']);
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

  describe('the list of the findings', () => {
    const row = (vuln_id: string, over: Partial<Row> = {}): Row => ({
      app_guid: 'app-1', app_name: 'my app', cf: 'https://api.a.example.com', droplet_guid: 'd1', engines: ['trivy', 'grype'], fixed: '1.2',
      headline: true, installed: '1.0', link: `https://nvd.example.com/${vuln_id}`, locations: null, org_name: 'org', owner: 'app',
      package: 'curl', severity: 'HIGH', severity_source: '', space_name: 'space', vuln_id, ...over,
    });
    const one = droplet('d1', { HIGH: 1 });
    const deferred = () => {
      let resolve!: () => void;
      return { promise: new Promise<void>(r => (resolve = r)), resolve: () => resolve() };
    };
    /** Answers all but the list: the app with these current droplets, and no history. */
    const app = (...running: AppDroplet[]): Answer => call => (call.path.startsWith('/v1/apps/app-1/history')
      ? { next_cursor: '', results: [] }
      : scannedApp({ running }));

    const asked = (host: FakeHost) => host.calls.filter(c => c.path === '/v1/findings');
    const all = (el: HTMLElement, selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector));
    const heads = (el: HTMLElement) => all(el, 'thead th app-abbr-text').map(text);
    const order = (el: HTMLElement) => text(el.querySelector('[data-test="sort-order"]')!);
    const headings = (el: HTMLElement) => all(el, 'h2').map(text);
    /** The text of each cell of a row, without the copy button and the keyboard choice at the end of the row. */
    const cells = (el: HTMLElement) => all(el, '[data-test="row"]').map(tr => Array.from(tr.querySelectorAll('td'), td => {
      const cell = td.cloneNode(true) as HTMLElement;
      cell.querySelectorAll('app-group-choice, [data-test="copy-value"]').forEach(e => e.remove());
      cell.querySelectorAll('.material-icons').forEach(e => e.remove());
      return text(cell);
    }));
    /** What the list says in place of rows. */
    const empty = (el: HTMLElement) => {
      const said = el.querySelector('[data-test="empty"]')!.cloneNode(true) as HTMLElement;
      said.querySelectorAll('[aria-hidden="true"]').forEach(e => e.remove());
      return text(said);
    };
    const column = (el: HTMLElement, n: number) => cells(el).map(row => row[n]);
    const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => row(`CVE-2026-${from + i}`));
    const down = () => new HostError(502, 'unreachable', 'down');
    const broken = (el: HTMLElement) => all(el, '[data-test="broken-off"]').map(text);
    const range = (el: HTMLElement) => text(el.querySelector('[data-test="page-range"]')!);
    const click = async (fixture: ComponentFixture<unknown>, selector: string) => {
      const found = all(fixture.nativeElement as HTMLElement, selector);
      expect(found, selector).toHaveLength(1);
      found[0].focus();
      found[0].click();
      await fixture.whenStable();
    };

    it('comes after the results, and names each finding, the worst first', async () => {
      const host = setup(app(one), {
        found: () => findings(row('CVE-2026-3', { severity: 'LOW', fixed: '' }), row('CVE-2026-20'), row('CVE-2026-1', { severity: 'CRITICAL' }), row('CVE-2026-3')),
      });
      const html = (await render()).nativeElement as HTMLElement;

      expect(headings(html)).toEqual(['Results for the current droplet', 'Vulnerabilities found', 'Current droplet', 'Other deployable droplets', 'History']);
      const section = html.querySelector('app-vulnscan-by-app-view')!.closest('section')!;
      expect(text(html.querySelector(`#${section.getAttribute('aria-labelledby')}`)!)).toBe('Vulnerabilities found');
      expect(heads(html)).toEqual(['Vulnerability', 'Severity', 'Package', 'Fixed in', 'Reported by']);
      expect(cells(html)).toEqual([
        ['CVE-2026-1', 'CRITICAL', 'curl 1.0', '1.2', 'grype, trivy'],
        ['CVE-2026-3', 'HIGH', 'curl 1.0', '1.2', 'grype, trivy'],
        ['CVE-2026-20', 'HIGH', 'curl 1.0', '1.2', 'grype, trivy'],
        ['CVE-2026-3', 'LOW', 'curl 1.0', 'no fix known', 'grype, trivy'],
      ]);
      expect(order(html)).toBe('Sorted by Severity, descending, then Vulnerability, ascending');
      expect(asked(host).map(c => [c.id, c.method, c.body])).toEqual([
        ['a', 'POST', { cf: 'https://api.a.example.com', scope: 'visible', droplets: ['running'], selectors: [{ app: 'app-1' }], limit: 1000 }],
      ]);
    });

    it('asks once, also when the tab is drawn again', async () => {
      const host = setup(app(one), { found: () => findings(row('CVE-2026-1')) });
      const fixture = await render();
      // Not componentRef.changeDetectorRef, which marks the view around the tab only.
      fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      await fixture.whenStable();
      expect(asked(host)).toHaveLength(1);
    });

    it('links a vulnerability by https only, and has a button that copies its ID', async () => {
      setup(app(one), { found: () => findings(row('CVE-2026-1'), row('CVE-2026-2', { link: 'http://nvd.example.com/2' })) });
      const html = (await render()).nativeElement as HTMLElement;

      expect(all(html, 'tbody a').map(a => a.getAttribute('href'))).toEqual(['https://nvd.example.com/CVE-2026-1']);
      expect(all(html, '[data-test="copy-value"] button').map(b => b.getAttribute('aria-label'))).toEqual(['Copy CVE-2026-1', 'Copy CVE-2026-2']);
    });

    it('names the next finding by its ID and its package, and counts the findings under the list', async () => {
      setup(app(one), { found: () => findings(row('CVE-2026-1'), row('CVE-2026-1', { package: 'zlib' })) });
      const html = (await render()).nativeElement as HTMLElement;

      expect(text(all(html, '[data-test="row"]')[0])).toContain('Next finding: CVE-2026-1, zlib 1.0');
      expect(text(html.querySelector('tfoot')!)).toBe('Total, all rows: 2 findings');
    });

    it('has no Statistics, which need the numbers of the Vulnerabilities page', async () => {
      setup(app(one), { found: () => findings(row('CVE-2026-1')) });
      const html = (await render()).nativeElement as HTMLElement;
      expect(html.querySelector('[data-test="show-statistics"]')).toBeNull();
    });

    // While a deployment moves the app from one droplet to the other.
    it('says of each finding which of two current droplets has it', async () => {
      setup(app(one, droplet('d2', { HIGH: 1 })), {
        found: () => findings(row('CVE-2026-1'), row('CVE-2026-2'), row('CVE-2026-1', { droplet_guid: 'd2' })),
      });
      const html = (await render()).nativeElement as HTMLElement;

      expect(heads(html)).toEqual(['Droplet', 'Vulnerability', 'Severity', 'Package', 'Fixed in', 'Reported by']);
      expect(cells(html).map(c => c.slice(0, 2))).toEqual([['d1', 'CVE-2026-1'], ['d2', 'CVE-2026-1'], ['d1', 'CVE-2026-2']]);
      expect(all(html, 'tfoot td, tfoot th').map(text).filter(Boolean)).toEqual(['Total, all rows', '3 findings']);
      // The same finding in both has a name of its own in each.
      expect(text(all(html, '[data-test="row"]')[0])).toContain('Next finding: CVE-2026-1, curl 1.0, droplet d2');
    });

    // The tab knows of the droplets there were when it opened.
    it('says it too when a deployment began after the droplets were read', async () => {
      setup(app(one), { found: () => findings(row('CVE-2026-1'), row('CVE-2026-1', { droplet_guid: 'd2' })) });
      const html = (await render()).nativeElement as HTMLElement;
      expect(heads(html)[0]).toBe('Droplet');
      expect(column(html, 0)).toEqual(['d1', 'd2']);
    });

    it('has no droplets to choose among the columns of an app with one', async () => {
      setup(app(one), { found: () => findings(row('CVE-2026-1')) });
      const fixture = await render();
      await click(fixture, '[data-test="columns-toggle"]');
      expect(all(fixture.nativeElement, '[data-row]').map(e => e.dataset['row'])).toEqual(['vuln', 'severity', 'package', 'fixed', 'engines']);
    });

    // Never an all-clear: the scanner does not say of every app that all its programs could be read.
    it.each([
      [['scanned'], 'No vulnerabilities found in what could be checked'],
      [['stale'], 'No vulnerabilities found in what could be checked'],
      [['scanned', 'stale'], 'No vulnerabilities found in what could be checked'],
      [['pending'], 'No vulnerabilities are known, but the current droplet is not fully scanned'],
      [['failed'], 'No vulnerabilities are known, but the current droplet is not fully scanned'],
      [['a new state'], 'No vulnerabilities are known, but the current droplet is not fully scanned'],
      [['scanned', 'pending'], 'No vulnerabilities are known, but not every current droplet is fully scanned'],
    ])('without findings, says what that means of current droplets that are %j', async (states, message) => {
      setup(app(...states.map((scan_state, i) => droplet(`d${i + 1}`, {}, { scan_state }))));
      const html = (await render()).nativeElement as HTMLElement;
      expect(empty(html)).toBe(message);
    });

    describe('with programs that could not be read', () => {
      const FOUND_NONE = 'No vulnerabilities found in what could be checked';
      const LINE_ONE = 'my app: 1 current droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted';
      const line = (el: HTMLElement) => text(el.querySelector('[data-test="unread"]')!);
      const clean = droplet('d1', {});
      const askedUnread = (host: FakeHost) => host.calls.filter(c => c.path.endsWith('/unread-programs')).map(c => [c.id, c.method, c.path]);

      it('says so by the results', async () => {
        const host = setup(app(clean), { unread: () => unread(['other', 'd1']) });
        const html = (await render()).nativeElement as HTMLElement;
        expect(line(html)).toBe(LINE_ONE);
        expect(html.querySelector('[data-test="unread"]')!.closest('section')!.getAttribute('aria-labelledby')).toBe('vulnscan-app-summary');
        expect(empty(html)).toBe(FOUND_NONE);
        expect(askedUnread(host)).toEqual([['a', 'GET', '/v1/cfs/https%3A%2F%2Fapi.a.example.com/unread-programs']]);
      });

      it('says so beside the findings', async () => {
        setup(app(one), { found: () => findings(row('CVE-2026-1')), unread: () => unread(['d1']) });
        const html = (await render()).nativeElement as HTMLElement;
        expect(line(html)).toBe(LINE_ONE);
        expect(column(html, 0)).toEqual(['CVE-2026-1']);
      });

      it('counts the current droplets that have one', async () => {
        setup(app(clean, droplet('d2', {})), { unread: () => unread(['d1', 'd2']) });
        expect(line((await render()).nativeElement)).toBe('my app: 2 current droplets have a program whose version could not be read. These programs were not checked, so their vulnerabilities are not counted');
      });

      it('is silent about those of other apps', async () => {
        setup(app(clean), { unread: () => unread(['other']) });
        const html = (await render()).nativeElement as HTMLElement;
        expect(line(html)).toBe('');
        expect(empty(html)).toBe(FOUND_NONE);
      });

      it.each<[string, Answer]>([
        ['failed', () => { throw new HostError(500, null, 'no'); }],
        ['is not known to the scanner', () => { throw new HostError(404, null, 'unknown path'); }],
        ['cannot be used', () => null],
      ])('has no line, and no error, when the call %s', async (_name, answer) => {
        setup(app(clean), { unread: answer });
        const html = (await render()).nativeElement as HTMLElement;
        expect(empty(html)).toBe(FOUND_NONE);
        expect(line(html)).toBe('');
        expect(html.querySelector('[role="alert"]')).toBeNull();
      });

      // A screen reader announces a text that comes into a region it already has.
      it('holds nothing back while it is asked, and then comes into a region that was there', async () => {
        const gate = deferred();
        setup(app(clean), { unread: () => gate.promise.then(() => unread(['d1'])) });
        const html = TestBed.createComponent(AppTabComponent).nativeElement as HTMLElement;
        await vi.waitFor(() => expect(html.querySelector('[data-test="empty"]')).not.toBeNull());
        expect(empty(html)).toBe(FOUND_NONE);
        expect(text(html.querySelector('[data-test="counts"]')!)).toBe('Findings by severity: none');
        const region = html.querySelector('[data-test="unread"]')!;
        expect([region.getAttribute('role'), line(html)]).toEqual(['status', '']);
        gate.resolve();
        await vi.waitFor(() => expect(line(html)).toBe(LINE_ONE));
        expect(html.querySelector('[data-test="unread"]')).toBe(region);
        expect(empty(html)).toBe(FOUND_NONE);
      });

      it('is not asked for an app without a current droplet', async () => {
        const host = setup(app());
        await render();
        expect(askedUnread(host)).toEqual([]);
      });
    });

    // The scanner has the current droplet of an app that does not run in another group, beside the app's older ones.
    describe('of an app that does not run', () => {
      const ALL = ['running', 'deployable', 'failed'];
      const groups = (host: FakeHost) => asked(host).map(c => (c.body as QueryBody).droplets);
      /** The findings of the droplets that run, and those of all. */
      const byGroup = (running: Row[], every: Answer): Answer => call => ((call.body as QueryBody).droplets!.length > 1 ? every(call) : findings(...running));
      const old = (n: number, from = 0) => many(n, from).map(r => ({ ...r, droplet_guid: 'd0' }));

      it.each([['is stopped', 'STOPPED'], ['has crashed, or has no instances', 'STARTED']])('lists those of its current droplet, and no other, when it %s', async (_name, cf_state) => {
        const host = setup(call => (call.path.includes('/history') ? none : scannedApp({ cf_state, running: [droplet('d1', { HIGH: 2 })], deployable: [droplet('d0', { HIGH: 1 }), droplet('d9', { HIGH: 1 })] })), {
          found: byGroup([], () => findings(row('CVE-2026-7', { droplet_guid: 'd0' }), row('CVE-2026-1'), row('CVE-2026-2'), row('CVE-2026-8', { droplet_guid: 'd9' }))),
        });
        const html = (await render()).nativeElement as HTMLElement;
        expect(groups(host)).toEqual([['running'], ALL]);
        expect(heads(html)[0]).toBe('Vulnerability');
        expect(column(html, 0)).toEqual(['CVE-2026-1', 'CVE-2026-2']);
        expect(range(html)).toBe('1 – 2 of 2');
        expect(text(html.querySelector('tfoot')!)).toBe('Total, all rows: 2 findings');
      });

      it('lists those of two current droplets, when one of them is not in the first answer', async () => {
        setup(app(one, droplet('d2', { LOW: 1 })), {
          found: byGroup([row('CVE-2026-1')], () => findings(row('CVE-2026-7', { droplet_guid: 'd0' }), row('CVE-2026-1'), row('CVE-2026-2', { droplet_guid: 'd2', severity: 'LOW' }))),
        });
        const html = (await render()).nativeElement as HTMLElement;
        expect(cells(html).map(c => c.slice(0, 2))).toEqual([['d1', 'CVE-2026-1'], ['d2', 'CVE-2026-2']]);
      });

      it.each<[string, AppDroplet[], Row[]]>([
        ['runs, and has older droplets', [one], [row('CVE-2026-1')]],
        ['runs two during a deployment', [one, droplet('d2', { HIGH: 1 })], [row('CVE-2026-1'), row('CVE-2026-1', { droplet_guid: 'd2' })]],
        ['has no findings', [droplet('d1', {})], []],
      ])('asks no more than once when it %s', async (_name, running, rows) => {
        const host = setup(call => (call.path.includes('/history') ? none : scannedApp({ running, deployable: [droplet('d0', { HIGH: 5 })] })), { found: () => findings(...rows) });
        await render();
        expect(groups(host)).toEqual([['running']]);
      });

      it('says of the findings of the current droplet only that the first are listed', async () => {
        setup(app(droplet('d1', { HIGH: 1500 })), {
          found: byGroup([], pagedFindings({ a: [old(1000), many(1000), [...many(500, 1000), ...many(9).map(r => ({ ...r, droplet_guid: 'd9' }))]] })), session: { listMaxSize: 1000 },
        });
        const html = (await render()).nativeElement as HTMLElement;
        expect(text(html.querySelector('[data-test="maxed"]')!)).toBe('There are 1,500 findings. The first 1,000 are listed.');
        expect(range(html)).toBe('1 – 25 of 1000');
      });

      it('lists all of the current droplet when only the older ones go past the size limit', async () => {
        setup(app(droplet('d1', { HIGH: 2 })), { found: byGroup([], pagedFindings({ a: [old(1000), old(500, 1000), many(2)] })), session: { listMaxSize: 1000 } });
        const html = (await render()).nativeElement as HTMLElement;
        expect(text(html.querySelector('[data-test="maxed"]')!)).toBe('');
        expect(range(html)).toBe('1 – 2 of 2');
      });

      it('says nothing of older droplets that could not be read', async () => {
        setup(app(one), { found: byGroup([], pagedFindings({ a: [[...many(1), row('CVE-2026-8', { droplet_guid: 'd9' })], down()] })) });
        const html = (await render()).nativeElement as HTMLElement;
        expect(broken(html)).toEqual([]);
        expect(range(html)).toBe('1 – 1 of 1');
      });

      it('says that the list could not be read when it broke off before the current droplet', async () => {
        setup(app(one), { found: byGroup([], pagedFindings({ a: [old(3), down()] })) });
        const html = (await render()).nativeElement as HTMLElement;
        expect(text(html.querySelector('[data-test="empty-error"]')!)).toContain('The vulnerabilities could not be read');
      });
    });

    // Another scan can be published between the two reads.
    it('says so when findings that were counted are not there', async () => {
      setup(app(one));
      expect(empty((await render()).nativeElement)).toBe('The findings counted above are not listed');
    });

    it.each(['scanned', 'stale', 'pending', 'failed', 'a new state'])('has the findings there are of a droplet that is %s', async scan_state => {
      setup(app(droplet('d1', { HIGH: 1 }, { scan_state })), { found: () => findings(row('CVE-2026-1')) });
      const html = (await render()).nativeElement as HTMLElement;
      expect(column(html, 0)).toEqual(['CVE-2026-1']);
      expect(html.querySelector('[data-test="empty"]')).toBeNull();
    });

    const throws = (status: number) => (): never => {
      throw new HostError(status, null, 'no');
    };
    it.each<[string, Answer, SetupOptions]>([
      ['no scanner serves the app', app(one), { served: false }],
      ['the scanner has no results the viewer may see', throws(404), {}],
      ['the app could not be read', throws(500), {}],
      ['the app has no current droplet', app(), {}],
    ])('is not there, and nothing is asked for it, when %s', async (_name, answer, opts) => {
      const host = setup(answer, opts);
      const html = (await render()).nativeElement as HTMLElement;
      expect(html.querySelector('app-vulnscan-by-app-view')).toBeNull();
      expect(headings(html)).not.toContain('Vulnerabilities found');
      expect(asked(host)).toEqual([]);
    });

    it('says itself that it could not be read, and asks again with Retry, while the rest of the tab stays', async () => {
      let fails = true;
      const host = setup(app(one), { found: () => (fails ? throws(500)() : findings(row('CVE-2026-1'))) });
      const fixture = await render();
      const html = fixture.nativeElement as HTMLElement;
      document.body.append(html);

      expect(text(html.querySelector('[data-test="empty-error"]')!)).toContain('The vulnerabilities could not be read');
      expect(text(html.querySelector('[data-test="counts"]')!)).toBe('Findings by severity: HIGH 1');
      expect(html.querySelector('[data-test="failed"], [data-test="history-failed"]')).toBeNull();
      const calls = host.calls.length;

      fails = false;
      await click(fixture, '[data-test="empty-error-retry"]');
      await vi.waitFor(() => expect(column(html, 0)).toEqual(['CVE-2026-1']));
      expect(host.calls.slice(calls).map(c => c.path)).toEqual(['/v1/findings']);
      // The button is gone: focus is on the heading of the list.
      expect(text(document.activeElement as HTMLElement)).toBe('Vulnerabilities found');
      html.remove();
    });

    // There are no filters here to narrow.
    it('says how many findings a list over the size limit has, and can load them all', async () => {
      const rows = Array.from({ length: 1001 }, (_, i) => row(`CVE-2026-${i}`));
      setup(app(one), {
        found: call => ((call.body as QueryBody).cursor
          ? { ...findings(...rows.slice(1000)), total: 1001 }
          : { ...findings(...rows.slice(0, 1000)), next: 'p1', total: 1001 }),
        session: { listMaxSize: 1000, listAllowLoadMaxed: true },
      });
      const fixture = await render();
      const html = fixture.nativeElement as HTMLElement;

      expect(text(html.querySelector('[data-test="maxed"]')!)).toBe('There are 1,001 findings. The first 1,000 are listed.');
      await click(fixture, '[data-test="load-all"]');
      await vi.waitFor(() => expect(text(html.querySelector('[data-test="maxed"]')!)).toBe(''));
      expect(text(html.querySelector('[data-test="page-range"]')!)).toBe('1 – 25 of 1001');
    });

    const said = (el: HTMLElement) => text(el.querySelector('[data-test="list-said"]')!);
    const LINE = 'CF a: its list could not be read in full';

    // Without a line the rows there are would pass for all of them.
    it('says when the read of it broke off, and reads it again with Retry', async () => {
      let answer: Answer = pagedFindings({ a: [many(1000), down()] });
      const host = setup(app(one), { found: call => answer(call) });
      const fixture = await render();
      const html = fixture.nativeElement as HTMLElement;
      document.body.append(html);
      expect(range(html)).toBe('1 – 25 of 1000');
      expect(broken(html)).toEqual([LINE]);
      expect(said(html)).toBe(LINE);
      const calls = host.calls.length;

      // Still broken: the line and the button stay, and focus on it.
      await click(fixture, '[data-test="read-again"]');
      expect(broken(html)).toEqual([LINE]);
      expect(document.activeElement).toBe(html.querySelector('[data-test="read-again"]'));

      const gate = deferred();
      const whole = pagedFindings({ a: [many(1000), many(1, 1000)] });
      answer = call => gate.promise.then(() => whole(call));
      const button = html.querySelector<HTMLButtonElement>('[data-test="read-again"]')!;
      button.click();
      await vi.waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
      expect(said(html)).toBe('Updating the list…');
      expect(broken(html)).toEqual([LINE]);
      expect(document.activeElement).toBe(button);
      button.click();

      gate.resolve();
      await fixture.whenStable();
      expect(range(html)).toBe('1 – 25 of 1001');
      expect(broken(html)).toEqual([]);
      expect(said(html)).toBe('');
      expect(html.querySelector('[data-test="read-again"]')).toBeNull();
      expect(document.activeElement).toBe(html.querySelector('[role="group"][aria-label="Findings"]'));
      expect(host.calls.slice(calls).map(c => c.path)).toEqual(Array(4).fill('/v1/findings'));
      html.remove();
    });

    it('says when it broke off while all of a list over the size limit were loaded', async () => {
      setup(app(one), { found: pagedFindings({ a: [many(1000), down(), many(1)] }), session: { listMaxSize: 1000, listAllowLoadMaxed: true } });
      const fixture = await render();
      const html = fixture.nativeElement as HTMLElement;
      document.body.append(html);
      expect(broken(html)).toEqual([]);
      await click(fixture, '[data-test="load-all"]');
      expect(broken(html)).toEqual([LINE]);
      expect(html.querySelector('[data-test="load-all"]')).toBeNull();
      expect(document.activeElement).toBe(html.querySelector('[role="group"][aria-label="Findings"]'));
      html.remove();
    });

    it('leaves it to the error of the list to show that nothing was read, and announces it', async () => {
      setup(app(one), { found: () => { throw down(); } });
      const html = (await render()).nativeElement as HTMLElement;
      expect(html.querySelector('[data-test="empty-error"]')).not.toBeNull();
      expect(broken(html)).toEqual([]);
      expect(said(html)).toBe('The vulnerabilities could not be read');
    });

    // A screen reader announces a text that comes into a region it already has.
    it('has one status region from the start, for the rows being read and the size of the list', async () => {
      const gates = [deferred(), deferred()];
      const paged = pagedFindings({ a: [many(1000), many(500, 1000)] });
      setup(app(one), { found: call => gates[(call.body as QueryBody).cursor ? 1 : 0].promise.then(() => paged(call)), session: { listMaxSize: 1500 } });
      const html = TestBed.createComponent(AppTabComponent).nativeElement as HTMLElement;
      await vi.waitFor(() => expect(html.querySelector('[data-test="list-said"]')).not.toBeNull());
      const region = html.querySelector('[data-test="list-said"]')!;
      expect(region.getAttribute('role')).toBe('status');
      // The list has a status of its own while it has no rows.
      expect(text(region as HTMLElement)).toBe('');

      gates[0].resolve();
      await vi.waitFor(() => expect(range(html)).toBe('1 – 25 of 1500'));
      expect(said(html)).toBe('Updating the list…');
      html.querySelector<HTMLButtonElement>('button[aria-label="Last page"]')!.click();
      await vi.waitFor(() => expect(said(html)).toBe('Reading the rows of this page…'));
      gates[1].resolve();
      await vi.waitFor(() => expect(said(html)).toBe(''));
      expect(html.querySelector('[data-test="list-said"]')).toBe(region);
    });

    it('announces that it has the first findings only', async () => {
      setup(app(one), { found: pagedFindings({ a: [many(1000), many(1)] }), session: { listMaxSize: 1000 } });
      expect(said((await render()).nativeElement)).toBe('There are 1,001 findings. The first 1,000 are listed.');
    });

    it('keeps its sort apart from that of the view by app', async () => {
      setup(app(one), { found: () => findings(row('CVE-2026-1'), row('CVE-2026-2', { severity: 'LOW' })) });
      const tab = await render();
      await click(tab, 'thead th[data-key="severity"] button');
      const sorted = 'Sorted by Severity, ascending, then Vulnerability, ascending';
      expect(order(tab.nativeElement)).toBe(sorted);
      expect(column(tab.nativeElement, 0)).toEqual(['CVE-2026-2', 'CVE-2026-1']);

      const byApp = TestBed.createComponent(ByAppViewComponent);
      byApp.componentRef.setInput('foundations', [foundation('a')]);
      byApp.componentRef.setInput('filters', NO_FILTERS);
      await byApp.whenStable();
      expect(order(byApp.nativeElement)).toBe('Sorted by Cloud Foundry, ascending');
      expect(heads(byApp.nativeElement)).toEqual(['App', 'Org / space', 'Cloud Foundry', 'Vulnerability', 'Severity', 'Package', 'Fixed in', 'Reported by']);

      expect(order((await render()).nativeElement)).toBe(sorted);
    });
  });
});
