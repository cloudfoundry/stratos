import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RouteReuseStrategy, Router, provideRouter, withRouterConfig } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { AuthSignalService, PageHeaderComponent } from '@stratosui/core';
import { Access, Foundation, HostError, OrgSummaries, OrgSummary } from '@stratosui/vulnscan-core';

import { CustomReuseStrategy } from '../../../../core/src/route-reuse-stragegy';
import { FakeCall, FakeHost, foundation } from '../../../../vulnscan-core/testing/fake-host';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { VULNSCAN_ROUTES } from '../../vulnscan-routing.module';
import { VULNSCAN_ENDPOINTS } from '../vulnerabilities/endpoints';
import { VULNSCAN_PLACES } from '../vulnerabilities/places';
import { VulnerabilitiesPageComponent } from '../vulnerabilities/vulnerabilities-page.component';
import { OrgSummaryPageComponent } from './org-summary-page.component';

const access = (level: Access['level'], org_summary_orgs: string[] = []): Access => ({ cf: '', level, foundation_scope: false, manage: false, org_summary_orgs });

function org(name: string, cves: number[], over: Partial<OrgSummary> = {}): OrgSummary {
  const affected = cves.length > 0 ? 1 : 0;
  return {
    org_guid: `g-${name}`, org_name: name, apps: { total: 2, affected }, instances: { set: { total: 3, affected }, running: { total: 2, affected }, unknown_apps: 0 },
    app_run_states: { running: 2 }, app_states: {}, db_stale_apps: 0, by_severity: { HIGH: 40 }, also_reported: 0, fixable: 0, unparsed_runtime_droplets: 0, cves, ...over,
  };
}

const NONE = { apps: { total: 0, affected: 0 }, instances: { set: { total: 0, affected: 0 }, running: { total: 0, affected: 0 }, unknown_apps: 0 }, app_run_states: {} };

// alpha has CVE-1 and CVE-2, beta CVE-2 and CVE-3, empty has no apps.
const summaries = (over: Partial<OrgSummaries> = {}): OrgSummaries => ({
  cf: '', as_of: '2026-12-28T15:44:17Z', last_pass_ok: true, results_from: '2026-12-28T08:12:18Z', results_to: '2026-12-28T15:44:24Z',
  cves: [
    { vuln_id: 'CVE-2026-1', severity: 'CRITICAL', fix_available: true, orgs: 1 },
    { vuln_id: 'CVE-2026-2', severity: 'HIGH', fix_available: false, orgs: 2 },
    { vuln_id: 'CVE-2026-3', severity: 'LOW', fix_available: true, orgs: 1 },
  ],
  orgs: [org('beta', [1, 2]), org('alpha', [0, 1]), org('empty', [], NONE)], named_apps: [],
  ...over,
});

type Answer = (call: FakeCall) => unknown;

/** Answers the page of the orgs, and that of the apps with nothing. */
const answers = (over: Record<string, Answer> = {}): Answer => call => {
  const path = call.path.split('?')[0].replace(/^\/v1\/cfs\/.*/, 'coverage');
  const own = over[`${call.id} ${path}`] ?? over[path];
  if (own) {
    return own(call);
  }
  return {
    '/v1/access': access('all'), '/v1/org-summaries': summaries(), coverage: { app_cf_states: {}, unparsed_runtime_droplets: 0 },
    '/v1/summary': { affected_apps: 0, affected_droplets: { running: 0, deployable: 0, failed: 0 }, also_reported: 0, app_states: {}, by_severity: {}, db_stale_apps: 0, scope: 'visible' },
    '/v1/findings': { rows: [], next: '', scope: 'visible', total: 0 },
  }[path];
};

async function open(url: string, answer = answers(), served: Foundation[] = [foundation('a')], host = new FakeHost(answer, { served, unserved: 0 })) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(VULNSCAN_ROUTES, withRouterConfig({ onSameUrlNavigation: 'reload' })),
      { provide: RouteReuseStrategy, useClass: CustomReuseStrategy },
      provideLocationMocks(), provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthSignalService, useValue: { sessionData: signal({ config: {} }) } },
      { provide: VULNSCAN_HOST, useValue: host },
      { provide: VULNSCAN_PLACES, useValue: { orgs: () => [], spaces: () => [], apps: () => [], loading: () => false, visit: () => {} } },
      { provide: VULNSCAN_ENDPOINTS, useValue: { find: () => undefined } },
    ],
  });
  for (const page of [OrgSummaryPageComponent, VulnerabilitiesPageComponent]) {
    TestBed.overrideComponent(page, { remove: { imports: [PageHeaderComponent] }, add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  }
  const harness = await RouterTestingHarness.create();
  document.body.append(harness.fixture.nativeElement);
  await harness.navigateByUrl(url);
  await harness.fixture.whenStable();
  const all = (selector: string) => Array.from((harness.fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
  const texts = (selector: string) => all(selector).map(e => e.textContent!.replace(/\s+/g, ' ').trim());
  const click = async (selector: string, text?: string) => {
    const target = all(selector).find(e => text === undefined || e.textContent!.replace(/\s+/g, ' ').trim() === text);
    expect(target, `${selector} ${text ?? ''}`).toBeDefined();
    target!.focus();
    target!.click();
    await harness.fixture.whenStable();
  };
  return {
    host, all, texts, click,
    /** By this column alone: a list starts with several, and a click adds one more. */
    sortBy: async (key: string) => {
      await click('[data-test="sort-mode-single"]');
      await click(`thead th[data-key="${key}"] button`);
    },
    /** The cells of each row, without those of the controls and the copy buttons. */
    rows: () => all('tbody tr').map(tr => Array.from(tr.querySelectorAll('td')).map(td => {
      const cell = td.cloneNode(true) as HTMLElement;
      cell.querySelector('[data-test="copy-value"]')?.remove();
      return cell.textContent!.replace(/\s+/g, ' ').trim();
    })).filter(cells => cells.length > 2),
    settled: () => harness.fixture.whenStable(),
    asked: () => host.calls.filter(c => c.path === '/v1/org-summaries').length,
    focused: () => document.activeElement?.getAttribute('data-test'),
    url: () => decodeURIComponent(TestBed.inject(Router).url),
  };
}

describe('OrgSummaryPageComponent', () => {
  afterEach(() => localStorage.clear());

  it('lists the orgs, the worst first, with what their apps do', async () => {
    const p = await open('/vulnscan/orgs?orgs=all');
    expect(p.texts('[data-test="orgs-line"]')).toEqual(['2 of 3 orgs affected: 2 of 4 apps, 2 of 6 instances (2 of the 4 running)']);
    expect(p.texts('[data-test="vulns-line"]')).toEqual(['3 vulnerabilities, 2 with a fix: CRITICAL 1, HIGH 1, LOW 1']);
    const rows = p.rows().map(cells => cells.join(' | '));
    expect(rows[0]).toContain('alpha | CRITICAL 1, HIGH 1 | 2 | 1 | 1 of 2 | 1 of 3 | 1 of 2 | 2 running');
    expect(rows[1]).toContain('beta | HIGH 1, LOW 1 | 2 | 1 |');
    expect(rows[2]).toContain('empty | none | 0 | 0 | – | – | – | No apps');
    expect(p.texts('[data-test="age"]')[0]).toMatch(/^Apps as of Dec 28, 2026.*; scan results from Dec 28, 2026.* to Dec 28, 2026/);
  });

  it('opens the vulnerabilities of an org, and the orgs of a vulnerability, without asking again', async () => {
    const p = await open('/vulnscan/orgs');
    await p.click('[data-test="cell-open"]', 'beta');
    expect(p.url()).toBe('/vulnscan/orgs?org=a:g-beta&view=cve');
    expect(p.rows().map(cells => cells.slice(0, 4).join(' | '))).toEqual([expect.stringContaining('CVE-2026-2 | HIGH | none known | alpha, beta'), expect.stringContaining('CVE-2026-3 | LOW | available | beta')]);
    expect(p.texts('[data-test="orgs-line"]')[0]).toContain('1 of 1 org affected');
    expect(p.focused()).toBe('view-cve');

    await p.click('[data-test="cell-open"]', 'alpha, beta');
    expect(p.url()).toBe('/vulnscan/orgs?cve=CVE-2026-2');
    expect(p.texts('[data-test="orgs-shown"]')).toEqual(['Only the orgs with CVE-2026-2']);
    expect(p.rows().map(cells => cells[0])).toEqual(['alpha', 'beta']);
    expect(p.focused()).toBe('view-org');

    await p.click('[data-test="every-org"]', 'Show all orgs');
    expect(p.rows().map(cells => cells[0])).toEqual(['alpha', 'beta', 'empty']);
    expect(p.url()).toBe('/vulnscan/orgs?orgs=all');
    expect(p.focused()).toBe('view-org');
    expect(p.asked()).toBe(1);
  });

  it('has a button that copies the vulnerability ID, by cve', async () => {
    const p = await open('/vulnscan/orgs?view=cve');
    expect(p.all('[data-test="copy-value"] button')[0]?.getAttribute('aria-label')).toBe('Copy CVE-2026-1');
  });

  describe('orgs without a vulnerability', () => {
    const LINE = '[data-test="orgs-shown"]';
    const names = (p: Awaited<ReturnType<typeof open>>) => p.rows().map(cells => cells[0]);

    it('are left out until all are asked for, and the totals count them', async () => {
      const p = await open('/vulnscan/orgs');
      expect(names(p)).toEqual(['alpha', 'beta']);
      expect(p.texts(LINE)).toEqual(['1 org has no vulnerability of these severities']);
      expect(p.texts('[data-test="orgs-line"]')[0]).toContain('2 of 3 orgs affected');

      await p.click('[data-test="every-org"]', 'Show all orgs');
      expect(p.url()).toBe('/vulnscan/orgs?orgs=all');
      expect(names(p)).toEqual(['alpha', 'beta', 'empty']);
      expect(p.texts(LINE)).toEqual(['All orgs, with the 1 that has no vulnerability of these severities']);
      expect(p.focused()).toBe('every-org');

      await p.click('[data-test="every-org"]', 'Hide those orgs');
      expect(p.url()).toBe('/vulnscan/orgs');
      expect(names(p)).toEqual(['alpha', 'beta']);
      expect(p.focused()).toBe('every-org');
      expect(p.asked()).toBe(1);
    });

    it('stay when they are named, or not checked yet', async () => {
      const p = await open('/vulnscan/orgs?org=a:g-empty&org=a:g-beta');
      expect(names(p)).toEqual(['beta', 'empty']);
      expect(p.texts(LINE)).toEqual([]);
      TestBed.resetTestingModule();
      const q = await open('/vulnscan/orgs', answers({ '/v1/org-summaries': () => summaries({ as_of: undefined }) }));
      expect(names(q)).toEqual(['alpha', 'beta', 'empty']);
      expect(q.texts(LINE)).toEqual([]);
    });

    it('stay when an app has no scan result, and the row says so', async () => {
      const states: Record<string, number>[] = [{ failed: 1, scanned: 2 }, { pending: 1 }, { unscanned: 1 }, { unsupported: 1 }, { newer_state: 1 }, { scanned: 1, stale: 1, no_droplet: 3 }, {}];
      const p = await open('/vulnscan/orgs', answers({ '/v1/org-summaries': () => summaries({ cves: [], orgs: states.map((app_states, i) => org(`o${i}`, [], { app_states })) }) }));
      expect(p.rows().map(cells => cells.slice(0, 2).join(' | '))).toEqual(['o0', 'o1', 'o2', 'o3', 'o4'].map(name => `${name} | none found, 1 app not scanned`));
      expect(p.texts(LINE)).toEqual(['2 orgs have no vulnerability of these severities']);
    });

    it('stay when a program could not be read, and the row says so', async () => {
      const orgs = [org('x', [], { unparsed_runtime_droplets: 1 }), org('y', [], { unparsed_runtime_droplets: 2, app_states: { pending: 1 } }), org('z', [])];
      const p = await open('/vulnscan/orgs', answers({ '/v1/org-summaries': () => summaries({ cves: [], orgs }) }));
      expect(p.rows().map(cells => cells.slice(0, 2).join(' | '))).toEqual([
        'x | none found, 1 droplet partly checked', 'y | none found, 1 app not scanned, 2 droplets partly checked',
      ]);
    });

    it('stay when the filter for orgs leaves some out', async () => {
      const p = await open('/vulnscan/orgs?without_org=a:g-beta');
      expect(names(p)).toEqual(['alpha', 'empty']);
      expect(p.texts(LINE)).toEqual([]);
    });

    it('can be shown when no other org is left', async () => {
      const p = await open('/vulnscan/orgs', answers({ '/v1/org-summaries': () => summaries({ cves: [], orgs: [org('x', []), org('y', [])] }) }));
      expect(p.texts(LINE)).toEqual(['2 orgs have no vulnerability of these severities']);
      expect(p.texts('app-signal-list').join()).toContain('No orgs for these filters');
      await p.click('[data-test="every-org"]');
      expect(names(p)).toEqual(['x', 'y']);
    });
  });

  it.each(['org', 'cve'])('names the one org chosen, with the way back to all, by %s', async view => {
    const p = await open(`/vulnscan/orgs?org=a:g-beta&view=${view}`);
    expect(p.texts('[data-test="orgs-shown"]')).toEqual(['Only org beta']);
    await p.click('[data-test="every-org"]', 'Show all orgs');
    expect(p.url()).toBe(view === 'org' ? '/vulnscan/orgs?orgs=all' : '/vulnscan/orgs?view=cve');
    expect(p.focused()).toBe(`view-${view}`);
  });

  it('sorts the vulnerabilities by how many orgs have them, not by the names', async () => {
    const p = await open('/vulnscan/orgs?view=cve', answers({ '/v1/org-summaries': () => summaries({ orgs: [org('zeta', [2]), ...['a', 'b', 'c', 'd'].map(n => org(n, [0])), org('beta', [1]), org('gamma', [1])] }) }));
    await p.sortBy('orgs');
    expect(p.rows().map(cells => cells[3])).toEqual(['zeta', 'beta, gamma', 'a, b, c +1 more'].map(text => expect.stringContaining(text)));
  });

  describe('the titles of the vulnerabilities', () => {
    const titled = (titles: (string | undefined)[]) => answers({
      '/v1/org-summaries': () => summaries({ cves: summaries().cves.map((c, i) => ({ ...c, title: titles[i] })) }),
    });
    const heads = (p: Awaited<ReturnType<typeof open>>) => p.texts('thead th app-abbr-text');

    it('are in a column after Vulnerability, as plain text that is not cut', async () => {
      const long = `<b>bold</b> ${'a very long title '.repeat(11)}end`;
      const p = await open('/vulnscan/orgs?view=cve', titled([long]));
      expect(heads(p).slice(0, 2)).toEqual(['Vulnerability', 'Title']);
      expect(p.rows().map(cells => cells[1])).toEqual([long, '', '']);
      expect(p.all('tbody b')).toHaveLength(0);
      expect(p.all('tbody tr > td:nth-child(2) .truncate, tbody tr > td:nth-child(2).truncate')).toHaveLength(0);
    });

    it('have no column when the scanner gives none', async () => {
      const p = await open('/vulnscan/orgs?view=cve');
      expect(heads(p).slice(0, 2)).toEqual(['Vulnerability', 'Severity']);
    });

    // CVE-2026-3 is beta's only.
    it('keep their column when the orgs chosen have no vulnerability with one', async () => {
      const p = await open('/vulnscan/orgs?view=cve&org=a:g-alpha', titled([undefined, undefined, 'Heap overflow']));
      expect(heads(p)).toContain('Title');
      expect(p.rows().map(cells => cells[1])).toEqual(['', '']);
    });

    it('sort, vulnerabilities without one last', async () => {
      const p = await open('/vulnscan/orgs?view=cve', titled([undefined, 'b', 'a']));
      await p.sortBy('title');
      expect(p.rows().map(cells => cells[0])).toEqual(['CVE-2026-3', 'CVE-2026-2', 'CVE-2026-1']);
      await p.click('thead th[data-key="title"] button');
      expect(p.rows().map(cells => cells[0])).toEqual(['CVE-2026-2', 'CVE-2026-3', 'CVE-2026-1']);
    });
  });

  describe('the apps of a vulnerability', () => {
    const named_apps = ['shop', 'app-10', 'app-2'].map(app_name => ({ app_guid: `g-${app_name}`, app_name }));
    const orgs = [
      org('beta', [1, 2], { cve_apps: [14, 1], cve_app_refs: [[], [0]] }), org('alpha', [0, 1], { cve_apps: [2, 1], cve_app_refs: [[1, 2], [0]] }),
      org('auditor', [2], { cve_apps: [1] }),
    ];
    const answer = answers({ '/v1/org-summaries': () => summaries({ orgs, named_apps }) });
    const apps = (p: Awaited<ReturnType<typeof open>>) => p.rows().map(cells => `${cells[0]} ${cells[4]}`.replace(/ (Next|Back to) .*/, ''));

    it('are named when there are few, else counted, and follow the field for orgs', async () => {
      const p = await open('/vulnscan/orgs?view=cve', answer);
      expect(p.texts('thead th')[4]).toContain('Apps');
      expect(apps(p)).toEqual(['CVE-2026-1 app-2, app-10', 'CVE-2026-2 15 apps', 'CVE-2026-3 2 apps']);
      TestBed.resetTestingModule();
      expect(apps(await open('/vulnscan/orgs?view=cve&org=a:g-alpha', answer))).toEqual(['CVE-2026-1 app-2, app-10', 'CVE-2026-2 shop']);
      TestBed.resetTestingModule();
      expect(apps(await open('/vulnscan/orgs?view=cve&org=a:g-auditor', answer))).toEqual(['CVE-2026-3 1 app']);
    });

    it('sort by their number', async () => {
      const p = await open('/vulnscan/orgs?view=cve&without_org=a:g-auditor', answer);
      await p.sortBy('apps');
      expect(apps(p)).toEqual(['CVE-2026-3 shop', 'CVE-2026-1 app-2, app-10', 'CVE-2026-2 15 apps']);
    });

    it('have no column when the scanner does not count them', async () => {
      const p = await open('/vulnscan/orgs?view=cve', answers({ '/v1/org-summaries': () => summaries({ named_apps: undefined }) }));
      expect(p.all('thead th').some(h => h.dataset['key'] === 'apps')).toBe(false);
      expect(p.rows()).toHaveLength(3);
    });

    it('are not known where one of several scanners does not count them', async () => {
      const p = await open('/vulnscan/orgs?view=cve', answers({
        'a /v1/org-summaries': () => summaries({ orgs, named_apps }),
        'b /v1/org-summaries': () => summaries({ orgs: [org('old', [0])], named_apps: undefined }),
      }), ['a', 'b'].map(foundation));
      expect(apps(p)).toEqual(['CVE-2026-1 not known', 'CVE-2026-2 15 apps', 'CVE-2026-3 2 apps']);
    });
  });

  describe('programs that could not be read', () => {
    const LINK = '[data-test="show-programs"]';
    /** Orgs with these numbers of droplets; the scanner says no apps of those the viewer only audits. */
    const give = (n: (number | undefined)[], audited: number[] = []) => answers({
      '/v1/org-summaries': () => summaries({
        orgs: n.map((unparsed_runtime_droplets, i) => org(`o${i}`, [0], {
          unparsed_runtime_droplets, cve_apps: [1], ...(audited.includes(i) ? {} : { cve_app_refs: [[]] }),
        } as Partial<OrgSummary>)),
      }),
    });

    it('have a warning over all the orgs, with the way to them', async () => {
      const p = await open('/vulnscan/orgs?org=a:g-o0', give([1, 2]));
      expect(p.texts('[data-test="coverage-alert"]')).toEqual([
        'CF a, all orgs: 3 running droplets have a program whose version could not be read. These programs were not checked, so their vulnerabilities are not counted',
      ]);
      expect(p.texts('[role="alert"]')).toEqual(p.texts('[data-test="coverage-alert"]'));
      expect(p.all(LINK).map(a => [a.getAttribute('href'), a.textContent])).toEqual([['/vulnscan/unread', 'Show the programs']]);
    });

    it('have no such way when they are in orgs whose apps the viewer does not see', async () => {
      const p = await open('/vulnscan/orgs', give([0, 1], [1]));
      expect(p.texts('[data-test="coverage-alert"]')).toEqual([
        'CF a, all orgs: 1 running droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted',
      ]);
      expect(p.all(LINK)).toEqual([]);
    });

    it('are listed for running droplets only, so the way to them says so or is not there', async () => {
      const failed = await open('/vulnscan/orgs?droplets=failed', give([1]));
      expect(failed.texts('[data-test="coverage-alert"]')[0]).toContain('all orgs: 1 droplet has a program');
      expect(failed.all(LINK)).toEqual([]);
      TestBed.resetTestingModule();
      const both = await open('/vulnscan/orgs?droplets=running&droplets=failed', give([1]));
      expect(both.texts(LINK)).toEqual(['Show the programs in running droplets']);
    });

    it('have a line when the scanner does not say how many there are', async () => {
      const p = await open('/vulnscan/orgs', give([undefined]));
      expect(p.texts('[data-test="coverage-alert"]')).toEqual(['CF a: its scanner does not say whether there are programs that could not be read, it has to be updated']);
      expect(p.all(LINK)).toEqual([]);
    });

    it('have no line when there are none', async () => {
      const p = await open('/vulnscan/orgs', give([0, 0]));
      expect(p.texts('[data-test="coverage-alert"]')).toEqual([]);
      expect(p.all(LINK)).toEqual([]);
    });
  });

  it('asks again for another severity', async () => {
    const p = await open('/vulnscan/orgs');
    await p.click('[data-test="severity-LOW"]');
    expect(p.asked()).toBe(2);
    expect(p.host.calls.at(-1)?.body).toMatchObject({ severities: ['CRITICAL', 'HIGH', 'MEDIUM', 'NEGLIGIBLE', 'UNKNOWN'] });
  });

  it('has severity between the views and the list, also with the filters and the totals hidden', async () => {
    const p = await open('/vulnscan/orgs?severity=HIGH');
    await p.click('[data-test="fold-filters"]');
    await p.click('[data-test="fold-totals"]');
    expect(p.texts('[data-test="filters-in-words"] li')).toEqual(['Droplets: Running']);
    expect(p.all('[aria-label="Totals"], [data-test="age"]')).toEqual([]);
    expect(p.all('[data-test="view-org"], [data-test="severity-all"], app-signal-list').map(e => e.dataset['test'] ?? 'list')).toEqual(['view-org', 'severity-all', 'list']);
    await p.click('[data-test="reset-filters"]');
    expect(p.url()).toBe('/vulnscan/orgs');
    await p.click('[data-test="fold-totals"]');
    expect(p.texts('[data-test="orgs-line"]')).toHaveLength(1);
  });

  it('offers the orgs that have a summary, and no field for spaces and apps', async () => {
    const p = await open('/vulnscan/orgs');
    expect(p.all('[data-test^="pick-"]').map(e => e.dataset['test'])).toEqual(['pick-cf', 'pick-org']);
    await p.click('[data-test="pick-org"]');
    expect(p.texts('[data-test="list-org"] label')).toEqual(['All orgs', 'beta', 'alpha', 'empty']);
  });

  it('names a CF only when there are several, and says which has no answer', async () => {
    const p = await open('/vulnscan/orgs', answers({
      'b /v1/org-summaries': () => { throw new HostError(404, null, '404 page not found', false); },
      'c /v1/org-summaries': () => { throw new HostError(502, 'unreachable', 'no'); },
      'd /v1/org-summaries': () => summaries({ as_of: undefined, last_pass_ok: false }),
    }), ['a', 'b', 'c', 'd'].map(foundation));
    expect(p.texts('[data-test="coverage-alert"]')).toEqual(['CF c: unreachable', 'CF b: its scanner does not have org summaries yet, it has to be updated']);
    expect(p.rows().slice(0, 2).map(cells => `${cells[1]}: ${cells[0]}, ${cells[8]}`)).toEqual([
      expect.stringMatching(/^CF a: alpha, 2 running/), expect.stringMatching(/^CF d: alpha, Not checked yet/),
    ]);
    expect(p.texts('[data-test="age"]')).toEqual([expect.stringMatching(/^CF a: apps as of /), expect.stringMatching(/^CF d: apps not checked yet/)]);
  });

  it('shows no numbers and no all-clear when the only scanner is too old', async () => {
    const p = await open('/vulnscan/orgs', answers({ '/v1/org-summaries': () => { throw new HostError(404, null, '404 page not found', false); } }));
    expect(p.texts('[data-test="coverage-alert"]')).toHaveLength(1);
    expect(p.all('[data-test="orgs-line"], app-signal-list')).toEqual([]);
  });

  it('says when the check after the last whole one did not finish', async () => {
    const p = await open('/vulnscan/orgs', answers({ '/v1/org-summaries': () => summaries({ last_pass_ok: false }) }));
    expect(p.texts('[data-test="age"]')[0]).toContain('as the check after that did not finish');
    // It is a warning, so it stays without the totals.
    await p.click('[data-test="fold-totals"]');
    expect(p.texts('[data-test="age"]')).toEqual([expect.stringContaining('as the check after that did not finish')]);
  });

  it('lines up the counts of the table of orgs, not the names in the other', async () => {
    const p = await open('/vulnscan/orgs');
    const numeric = () => p.all('tbody tr:first-child td')
      .flatMap((cell, i) => cell.hasAttribute('data-numeric') ? [p.all('thead th')[i].dataset['key']] : []);
    expect(numeric()).toEqual(['vulns', 'fixable', 'apps', 'instances', 'running']);
    await p.click('[data-test="view-cve"]');
    expect(numeric()).toEqual([]);
  });

  it('has statistics of all the orgs the filters leave, and no Columns button beside them', async () => {
    const p = await open('/vulnscan/orgs');
    expect(p.all('[data-test="columns-toggle"]')).toHaveLength(1);
    await p.click('[data-test="show-statistics"]');
    expect(p.url()).toBe('/vulnscan/orgs?show=statistics');
    expect(p.texts('[data-test="card"] h3')).toEqual(['Orgs with the most critical', 'Apps now', 'Vulnerabilities in the most orgs', 'Vulnerabilities with and without a fix']);
    expect(p.texts('[data-card="top-orgs"] li')).toEqual(['alpha 1 critical', 'beta 0 critical, 1 high']);
    expect(p.texts('[data-card="apps-now"] li')).toEqual(['Running 4']);
    expect(p.all('[data-test="columns-toggle"]')).toHaveLength(0);
    await p.click('[data-test="view-cve"]');
    expect(p.texts('[data-test="card"] h3')[0]).toBe('Vulnerabilities in the most orgs');
    expect(p.asked()).toBe(1);
  });

  it.each(['org', 'cve'])('has the statistics by %s when no org has a vulnerability', async view => {
    const p = await open(`/vulnscan/orgs?view=${view}&show=statistics`, answers({ '/v1/org-summaries': () => summaries({ cves: [], orgs: [org('calm', [])] }) }));
    expect(p.texts('[data-card="apps-now"] li')).toEqual(['Running 2']);
    expect(p.texts('[data-card="fix"] [data-test="card-note"]')).toEqual(['No vulnerabilities found']);
  });

  it('counts in the statistics only the orgs chosen, and says when a CF is missing', async () => {
    const p = await open('/vulnscan/orgs?org=a:g-beta&show=statistics');
    expect(p.texts('[data-card="top-orgs"] li')).toEqual(['beta 0 critical, 1 high']);
    expect(p.texts('[data-card="fix"] li')).toEqual(['Fix available 1', 'No fix known 1']);
    expect(p.texts('[data-card="apps-now"] li')).toEqual(['Running 2']);
    expect(p.texts('[data-test="card-note"]').join()).not.toContain('could be read');
  });

  it.each([['fails', new HostError(502, 'unreachable', 'no')], ['is too old', new HostError(404, null, '404 page not found', false)]])('says in the statistics when the scanner of a CF %s', async (_, error) => {
    const p = await open('/vulnscan/orgs?show=statistics', answers({ 'b /v1/org-summaries': () => { throw error; } }), [foundation('a'), foundation('b')]);
    expect(p.texts('[data-card="fix"] [data-test="card-note"]')).toEqual(['3 vulnerabilities', 'Of the Cloud Foundry endpoints that could be read']);
  });

  it('shows nothing of a link that is no vulnerability ID', async () => {
    const p = await open('/vulnscan/orgs?cve=call%20555%20now');
    expect(p.texts('[data-test="orgs-shown"]').join()).not.toContain('555');
    expect(p.rows()).toHaveLength(2);
  });

  it('has a switch between the pages that the viewer may see, which keeps the filters', async () => {
    const p = await open('/vulnscan/orgs?severity=HIGH&view=cve');
    expect(p.all('[data-test^="switch-"]').map(e => [e.textContent!.trim(), e.getAttribute('aria-current')])).toEqual([['Apps', null], ['Orgs', 'page'], ['Look up a CVE', null]]);
    await p.click('[data-test="switch-apps"]');
    expect(p.url()).toBe('/vulnscan?severity=HIGH');
    expect(p.all('[data-test="switch-apps"]')[0].getAttribute('aria-current')).toBe('page');
  });

  it('takes an org auditor from the apps to the orgs, without a switch', async () => {
    const p = await open('/vulnscan', answers({ '/v1/access': () => access('org_summary', ['g-alpha']) }));
    expect(p.url()).toBe('/vulnscan/orgs');
    expect(p.rows()).toHaveLength(2);
    expect(p.all('[data-test^="switch-"]')).toEqual([]);
  });

  it('does not offer the orgs to a viewer of apps only, and says so on their page', async () => {
    const p = await open('/vulnscan', answers({ '/v1/access': () => access('visible') }));
    expect(p.texts('[data-test^="switch-"]')).toEqual(['Apps', 'Look up a CVE']);
    TestBed.resetTestingModule();
    const q = await open('/vulnscan/orgs', answers({ '/v1/access': () => access('visible') }));
    expect(q.texts('[data-test="none-visible"]')).toEqual(['No org summaries are visible to you']);
    expect(q.asked()).toBe(0);
  });
});
