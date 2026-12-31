import { Location } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { CUSTOM_ELEMENTS_SCHEMA, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { RouteReuseStrategy, Router, provideRouter, withRouterConfig } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthSignalService, PageHeaderComponent } from '@stratosui/core';
import { EndpointModel, SessionDataConfig } from '@stratosui/store';
import { seedEndpointsDataService } from '@stratosui/store/testing';
import {
  Access,
  AppCounts,
  Buildpack,
  CVE,
  Coverage,
  Foundation,
  FoundationId,
  Foundations,
  HostError,
  Package,
  QueryBody,
  Row,
  SEVERITIES,
  Summary,
} from '@stratosui/vulnscan-core';

import { CustomReuseStrategy } from '../../../../core/src/route-reuse-stragegy';
import { FakeCall, FakeHost, foundation, pagedFindings, untilAborted } from '../../../../vulnscan-core/testing/fake-host';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { VULNSCAN_ROUTES } from '../../vulnscan-routing.module';
import { VULNSCAN_ENDPOINTS, VulnscanEndpoints } from './endpoints';
import { Place, VULNSCAN_PLACES, VulnscanPlaces } from './places';
import { VULNSCAN_SAVE_FILE } from './save-file';
import { VulnerabilitiesPageComponent } from './vulnerabilities-page.component';

// A host that also records downloads.
class Host extends FakeHost {
  readonly downloads: { id: FoundationId; body: QueryBody; accept: string }[] = [];

  override async download(id: FoundationId, body: QueryBody, accept: string): Promise<Blob> {
    this.downloads.push({ id, body, accept });
    return exported(accept);
  }
}

/** An export of two rows, with the scanner's last line unless it was cut short. */
function exported(accept: string, complete = true): Blob {
  return accept === 'text/csv'
    ? new Blob(['cf,app_guid\n', 'a,p1\n', 'a,p2\n', ...(complete ? ['#complete,2,visible\n'] : [])])
    : new Blob(['{"app_guid":"p1"}\n', '{"app_guid":"p2"}\n', ...(complete ? ['{"complete":true,"rows":2,"scope":"visible"}\n'] : [])]);
}

/** The second endpoint of CF a: same API URL, another id. */
const twin = (): Foundation => ({ ...foundation('a'), id: 'a2' });

function access(level: Access['level'] = 'visible'): Access {
  return { cf: '', level, foundation_scope: false, manage: false, org_summary_orgs: [] };
}

function summary(affected: number): Summary {
  return { affected_apps: affected, affected_droplets: { running: affected, deployable: 10 * affected, failed: 1 }, also_reported: 0, app_states: {}, by_severity: { HIGH: affected }, db_stale_apps: 0, scope: 'visible' };
}

function row(cf: string, n: number): Row {
  const key = String(n).padStart(5, '0');
  return {
    app_guid: `app-${key}`, app_name: `app ${key}`, cf, droplet_guid: 'd', engines: ['grype'], fixed: '',
    headline: true, installed: '1.0', link: '', locations: null, org_name: 'org', owner: 'app',
    package: 'pkg', severity: 'HIGH', severity_source: '', space_name: 'space', vuln_id: `CVE-2026-${key}`,
  };
}

function pkg(name: string, vulnIds: number): Package {
  return { also_reported: 0, apps: 1, by_severity: { HIGH: vulnIds }, droplets: 1, engines: ['grype'], installed: '1.0', name, vuln_ids: vulnIds };
}

function buildpack(name: string, over: Partial<Buildpack> = {}): Buildpack {
  return { also_reported: 0, apps: 1, by_severity: { HIGH: 1 }, droplets: 1, engines: ['grype'], name, stack: 'cflinuxfs4', version: '1.0', ...over };
}

function cve(id: string, over: Partial<CVE> = {}): CVE {
  return { apps: 1, droplets: 1, engines: ['grype'], fix_available: false, headline: true, orgs: 1, severity: 'HIGH', vuln_id: id, ...over };
}

function appCounts(name: string, by_severity: Record<string, number>, over: Partial<AppCounts> = {}): AppCounts {
  return { also_reported: 0, app_guid: `g-${name}`, app_name: name, by_severity, droplets: 1, engines: ['grype'], org_guid: 'o1', org_name: 'org', space_name: 'space', ...over };
}

type Answer = (call: FakeCall) => unknown;

/** The path of the coverage question, whose own path names the CF. */
const COVERAGE = '/v1/cfs/{cf}/coverage';

/** The path of a call, without its query or the CF in it. */
const pathOf = (call: FakeCall) => call.path.split('?')[0].replace(/^\/v1\/cfs\/[^/]+\/coverage$/, COVERAGE);

/** The coverage answer of a CF with `n` running droplets whose runtime could not be read. */
const unparsed = (n: number) => ({ app_cf_states: {}, unparsed_runtime_droplets: n });

/** Answers every scanner path with an empty or plain result, unless `over` answers it. */
function answers(over: Partial<Record<string, Answer>> = {}): Answer {
  return call => {
    const path = pathOf(call);
    const own = over[`${call.id} ${path}`] ?? over[path];
    if (own) {
      return own(call);
    }
    switch (path) {
      case '/v1/access': return access();
      case COVERAGE: return unparsed(0);
      case '/v1/summary': return summary(0);
      case '/v1/apps': return { apps: [], scope: 'visible' };
      case '/v1/findings': return { rows: [], next: '', scope: 'visible', total: 0 };
      case '/v1/cves': return { cves: [], scope: 'visible' };
      case '/v1/packages': return { packages: [], scope: 'visible' };
      case '/v1/buildpacks': return { buildpacks: [], scope: 'visible' };
    }
    throw new Error(`no answer for ${call.method} ${call.path}`);
  };
}

const places: VulnscanPlaces = {
  orgs: (cf): Place[] => [{ guid: 'o1', name: `Org one of ${cf}` }, { guid: 'o2', name: `Org two of ${cf}` }],
  spaces: cf => [{ guid: 's1', name: `Space one of ${cf}`, org: 'o1' }],
  apps: cf => [{ guid: 'p1', name: `App one of ${cf}`, space: 's1' }],
  loading: () => false,
  visit: () => {},
};

// Stratos knows endpoint 'off' (registered, not connected), not 'gone'.
const endpoints: VulnscanEndpoints = {
  find: id => (id === 'off' ? { name: 'CF off', connected: false } : undefined),
};

let saved: { blob: Blob; name: string }[] = [];
/** What the operator set, as the session gives it. */
let session: SessionDataConfig = {};

/** An answer held back until the spec lets it go. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>(r => (resolve = r));
  return { promise, resolve };
}

@Component({ template: 'another page' })
class OtherPageComponent {}

// The routes, the reuse strategy and the router option are the app's
// (app.module.ts, app.routing.ts): they decide whether the page is kept
// when the query changes.
async function create(host: FakeHost, own: VulnscanPlaces = places): Promise<RouterTestingHarness> {
  saved = [];
  TestBed.configureTestingModule({
    providers: [
      provideRouter([...VULNSCAN_ROUTES, { path: 'other', component: OtherPageComponent }], withRouterConfig({ onSameUrlNavigation: 'reload' })),
      { provide: RouteReuseStrategy, useClass: CustomReuseStrategy },
      provideLocationMocks(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: AuthSignalService, useValue: { sessionData: signal({ config: session }) } },
      { provide: VULNSCAN_HOST, useValue: host },
      { provide: VULNSCAN_PLACES, useValue: own },
      { provide: VULNSCAN_ENDPOINTS, useValue: endpoints },
      { provide: VULNSCAN_SAVE_FILE, useValue: (blob: Blob, name: string) => saved.push({ blob, name }) },
    ],
  });
  // The page header needs the whole dashboard; the page's own content is
  // what these specs read.
  TestBed.overrideComponent(VulnerabilitiesPageComponent, {
    remove: { imports: [PageHeaderComponent] },
    add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
  });
  const harness = await RouterTestingHarness.create();
  // As the app's start-up does, so Back moves the router.
  TestBed.inject(Router).setUpLocationChangeListener();
  return harness;
}

async function render(url: string, host: FakeHost) {
  const harness = await create(host);
  await harness.navigateByUrl(url, VulnerabilitiesPageComponent);
  await harness.fixture.whenStable();
  return harness;
}

function listed(served: Foundation[], unserved = 0): Foundations {
  return { served, unserved };
}

const all = (harness: RouterTestingHarness, selector: string): HTMLElement[] =>
  Array.from(harness.routeNativeElement!.querySelectorAll<HTMLElement>(selector));
const one = (harness: RouterTestingHarness, selector: string): HTMLElement | null =>
  harness.routeNativeElement!.querySelector<HTMLElement>(selector);
const texts = (harness: RouterTestingHarness, selector: string) => all(harness, selector).map(e => e.textContent!.replace(/\s+/g, ' ').trim());
/** The text of a cell without its copy button, whose icon is text too. */
const valueText = (cell: Element) => {
  const copy = cell.cloneNode(true) as Element;
  copy.querySelector('[data-test="copy-value"]')?.remove();
  return copy.textContent!.replace(/\s+/g, ' ').trim();
};
/** Each CF's place in the export menu: its text, then the text of its buttons. */
const exportChoices = (harness: RouterTestingHarness) => all(harness, '[data-test="export-cf"]')
  .map(li => Array.from(li.childNodes).filter(n => n.nodeType !== Node.COMMENT_NODE).map(n => n.textContent!.trim()).filter(Boolean));
const callsTo = (host: FakeHost, path: string) => host.calls.filter(c => pathOf(c) === path);
/** The calls for findings: every call but the questions the page asks once a visit. */
const asked = (host: FakeHost) => host.calls.map(pathOf).filter(path => path !== '/v1/access' && path !== COVERAGE);
const query = () => new URLSearchParams(TestBed.inject(Router).url.split('?')[1] ?? '');

const box = (harness: RouterTestingHarness, name: string) => one(harness, `input[type="checkbox"][data-test="${name}"]`) as HTMLInputElement;
const checkedSeverities = (harness: RouterTestingHarness) => SEVERITIES.filter(s => box(harness, `severity-${s}`).checked);
const checkedDroplets = (harness: RouterTestingHarness) => ['running', 'deployable', 'failed'].filter(kind => box(harness, `droplets-${kind}`).checked);
const allBox = (harness: RouterTestingHarness) => {
  const { checked, indeterminate } = box(harness, 'severity-all');
  return { checked, indeterminate };
};

async function settle(harness: RouterTestingHarness): Promise<void> {
  await harness.fixture.whenStable();
}

/** What the button of a field says is chosen. */
const fieldText = (harness: RouterTestingHarness, name: string) => texts(harness, `[data-test="pick-${name}"] > span:first-child`)[0];
const fieldTexts = (harness: RouterTestingHarness) => ['cf', 'org', 'space', 'app'].map(name => fieldText(harness, name));
/** The boxes of the open list of a field, All first, as "[x] name". */
const boxesIn = (harness: RouterTestingHarness, name: string) => all(harness, `[data-test="list-${name}"] label`).map(label => {
  const { checked, indeterminate } = label.querySelector('input')!;
  return `[${indeterminate ? '-' : checked ? 'x' : ' '}] ${label.textContent!.trim()}`;
});

async function openField(harness: RouterTestingHarness, name: string): Promise<void> {
  const button = one(harness, `[data-test="pick-${name}"]`)!;
  if (button.getAttribute('aria-expanded') !== 'true') {
    await click(harness, button);
  }
}

/** Clicks the box of a value in the list of a field, or its All box. */
async function flip(harness: RouterTestingHarness, name: string, value: string): Promise<void> {
  await openField(harness, name);
  await click(harness, one(harness, value === 'all' ? `[data-test="${name}-all"]` : `[data-test="${name}-box"][value="${value}"]`));
}

async function click(harness: RouterTestingHarness, element: HTMLElement | null): Promise<void> {
  expect(element).not.toBeNull();
  element!.click();
  await settle(harness);
}

/** Each text the page's status region, or another region, comes to hold from now on. */
function listen(harness: RouterTestingHarness, selector = '[role="status"]'): string[] {
  const heard: string[] = [];
  const element = one(harness, selector)!;
  const text = () => element.textContent!.replace(/\s+/g, ' ').trim();
  let last = text();
  new MutationObserver(() => {
    const now = text();
    if (now !== last) {
      last = now;
      if (now) {
        heard.push(now);
      }
    }
  }).observe(element, { childList: true, characterData: true, subtree: true });
  return heard;
}

describe('VulnerabilitiesPageComponent', () => {
  afterEach(() => {
    vi.useRealTimers();
    session = {};
    // The sort and page size kept for each list.
    localStorage.clear();
  });

  it('shows a refused CF as incomplete, not zero', async () => {
    const refused = () => {
      throw new HostError(401, 'refused', 'token refused');
    };
    const host = new Host(
      answers({ 'a /v1/summary': () => summary(3), 'b /v1/summary': refused, 'b /v1/findings': refused }),
      listed([foundation('a'), foundation('b')]),
    );
    const harness = await render('/vulnscan', host);

    // One line for CF b, though both its summary and its rows failed.
    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['refused: the scanner did not accept your session for CF b, try reconnecting it']);
    expect(texts(harness, '[data-test="cf-total"]')).toEqual(['CF a: 3 droplets affected, in 3 apps', 'CF b: —']);
    expect(texts(harness, '[data-test="affected-total"]')[0]).toContain('3 droplets affected, in 3 apps');
  });

  it('says how many apps and instances the affected ones are of, where the scanner says', async () => {
    const instances = { set: { total: 34, affected: 32 }, running: { total: 31, affected: 29 }, unknown_apps: 1 };
    const host = new Host(
      answers({ 'a /v1/summary': () => ({ ...summary(29), apps_total: 1532, instances }), 'b /v1/summary': () => summary(3) }),
      listed([foundation('a'), foundation('b')]),
    );
    const harness = await render('/vulnscan', host);
    // CF b has an older scanner: a total of the two would pass for the whole.
    expect(texts(harness, '[data-test="affected-total"]')).toEqual(['32 droplets affected, in 32 apps']);
    expect(texts(harness, '[data-test="cf-total"]')).toEqual([
      'CF a: 29 droplets affected, in 29 of 1532 apps, 32 of 34 instances (29 of the 31 running), not counting the instances of 1 app that could not be read',
      'CF b: 3 droplets affected, in 3 apps',
    ]);
  });

  it('shows a single refused CF as a dash, never 0', async () => {
    const host = new Host(
      answers({ '/v1/summary': () => { throw new HostError(401, 'refused', 'token refused'); } }),
      listed([foundation('a')]),
    );
    const harness = await render('/vulnscan', host);

    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['refused: the scanner did not accept your session for CF a, try reconnecting it']);
    expect(texts(harness, '[data-test="cf-total"]')).toEqual(['CF a: —']);
    const total = texts(harness, '[data-test="affected-total"]')[0];
    // Its list was read, so a scanner did answer.
    expect(total).toBe('Droplets affected: — (the totals could not be read)');
  });

  // A link can name a CF this viewer has not connected: no query goes to
  // it, so it must read as missing, not as a CF with no findings.
  it('shows a linked CF that Stratos knows but the viewer has not connected as not connected', async () => {
    const host = new Host(answers(), listed([foundation('a'), foundation('b')]));
    const harness = await render('/vulnscan?cf=off', host);

    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF off: not connected, connect it on the Endpoints page']);
    expect(fieldText(harness, 'cf')).toBe('CF off');
    expect(texts(harness, '[data-test="cf-total"]')).toEqual(['CF off: —']);
    expect(texts(harness, '[data-test="affected-total"]')).toEqual(['Droplets affected: — (no scanner was asked)']);
    expect(texts(harness, '[role="status"]')[0]).toBe('No scanner was asked');
    // The link stays narrowed to that CF: nothing else is asked.
    expect(callsTo(host, '/v1/summary')).toHaveLength(0);
    expect(callsTo(host, '/v1/findings')).toHaveLength(0);

    const csv = one(harness, '[data-test="export-csv"]')!;
    expect(csv.getAttribute('aria-disabled')).toBe('true');
    expect(texts(harness, '[data-test="export-why"]')).toEqual(['Nothing to export: no scanner was asked']);
    await click(harness, csv);
    expect(host.downloads).toHaveLength(0);
    expect(saved).toHaveLength(0);
  });

  it('shows a linked CF that Stratos does not know as unknown', async () => {
    const host = new Host(answers({ '/v1/summary': () => summary(2) }), listed([foundation('a'), foundation('b')]));
    const harness = await render('/vulnscan?cf=a&cf=gone', host);

    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['Unknown Cloud Foundry: no such endpoint']);
    expect(fieldText(harness, 'cf')).toBe('Unknown Cloud Foundry, CF a');
    expect(texts(harness, '[data-test="cf-total"]')).toEqual(['CF a: 2 droplets affected, in 2 apps', 'Unknown Cloud Foundry: —']);
    expect(texts(harness, '[data-test="affected-total"]')[0]).toBe('2 droplets affected, in 2 apps of the Cloud Foundry endpoints that could be read');
    expect(callsTo(host, '/v1/summary').map(c => c.id)).toEqual(['a']);

    // The one file there is names its CF, since it is not all the link asks for.
    expect(exportChoices(harness)).toEqual([['CF a', 'CSV', 'JSON lines'], ['Unknown Cloud Foundry: no export']]);
    await click(harness, one(harness, '[data-test="export-csv"]'));
    expect(host.downloads.map(d => d.id)).toEqual(['a']);
  });

  // Without this every other CF would be shown whole beside that one org.
  it('asks only the CF of an org a link names without its CF', async () => {
    const host = new Host(answers(), listed([foundation('a'), foundation('b')]));
    const harness = await render('/vulnscan?org=a:o1', host);

    expect(callsTo(host, '/v1/summary').map(c => [c.id, (c.body as QueryBody).selectors])).toEqual([['a', [{ org: 'o1' }]]]);
    expect(callsTo(host, '/v1/findings').map(c => c.id)).toEqual(['a']);
    expect(fieldTexts(harness)).toEqual(['All Cloud Foundries', 'Org one of a', 'All spaces', 'All apps']);
  });

  it('names the CF of an org as missing when no scanner here answers for it', async () => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan?org=gone:o1', host);

    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['Unknown Cloud Foundry: no such endpoint']);
    expect(callsTo(host, '/v1/summary')).toHaveLength(0);
  });

  it('filters round-trip through the URL', async () => {
    const host = new Host(answers(), listed([foundation('a'), foundation('b')]));
    const harness = await render('/vulnscan?cf=a&org=a:o1&severity=HIGH&droplets=deployable&view=cve', host);

    // The filters from the URL reach the scanner, for CF a only.
    expect(callsTo(host, '/v1/summary').map(c => [c.id, c.body])).toEqual([
      ['a', { cf: 'https://api.a.example.com', scope: 'visible', droplets: ['deployable'], selectors: [{ org: 'o1' }], severities: ['HIGH'] }],
    ]);
    expect(callsTo(host, '/v1/cves').map(c => c.id)).toEqual(['a']);
    expect(fieldTexts(harness)).toEqual(['CF a', 'Org one of a', 'All spaces', 'All apps']);
    expect(checkedSeverities(harness)).toEqual(['HIGH']);
    expect(checkedDroplets(harness)).toEqual(['deployable']);
    expect((one(harness, '[data-test="view-cve"]') as HTMLElement).getAttribute('aria-pressed')).toBe('true');

    // A change goes into the URL, and the rest of it stays.
    await click(harness, one(harness, 'input[data-test="severity-CRITICAL"]'));
    expect(query().getAll('severity')).toEqual(['CRITICAL', 'HIGH']);
    expect(query().getAll('org')).toEqual(['a:o1']);
    expect(query().get('view')).toBe('cve');

    await click(harness, box(harness, 'droplets-running'));
    expect(query().getAll('droplets')).toEqual(['running', 'deployable']);
    expect(callsTo(host, '/v1/summary').at(-1)!.body).toMatchObject({ droplets: ['running', 'deployable'] });

    // Back undoes it.
    TestBed.inject(Location).back();
    await vi.waitFor(() => expect(query().getAll('droplets')).toEqual(['deployable']));
    await settle(harness);
    expect(checkedDroplets(harness)).toEqual(['deployable']);
  });

  it('checks the running droplets by default, and each group on its own', async () => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan', host);
    expect(checkedDroplets(harness)).toEqual(['running']);
    expect(query().has('droplets')).toBe(false);

    await click(harness, box(harness, 'droplets-failed'));
    expect(checkedDroplets(harness)).toEqual(['running', 'failed']);
    await click(harness, box(harness, 'droplets-running'));
    expect(query().getAll('droplets')).toEqual(['failed']);
    expect((callsTo(host, '/v1/summary').at(-1)!.body as QueryBody).droplets).toEqual(['failed']);
  });

  it('shows the droplets of each group beside its box, and their sum over the checked ones', async () => {
    const counts = { affected_droplets: { running: 18, deployable: 23, failed: 1 } };
    const host = new Host(answers({ '/v1/summary': () => ({ ...summary(18), ...counts }) }), listed([foundation('a')]));
    const harness = await render('/vulnscan', host);
    const beside = () => ['running', 'deployable', 'failed'].map(g => texts(harness, `[data-test="count-${g}"]`)[0]);
    expect(beside()).toEqual(['(18)', '(23)', '(1)']);
    expect(box(harness, 'droplets-running').closest('label')!.textContent!.trim()).toBe('Running (18)');
    expect(texts(harness, '[data-test="affected-total"]')).toEqual(['18 droplets affected, in 18 apps']);

    await click(harness, box(harness, 'droplets-deployable'));
    expect(texts(harness, '[data-test="affected-total"]')).toEqual(['41 droplets affected, in 18 apps']);

    // They do not depend on the boxes, so they help to choose one.
    await click(harness, one(harness, '[data-test="droplets-clear"]'));
    expect(beside()).toEqual(['(18)', '(23)', '(1)']);
    // They do on the other filters.
    await click(harness, box(harness, 'severity-LOW'));
    expect(beside()).toEqual([undefined, undefined, undefined]);
  });

  it('shows no numbers beside the boxes when no totals could be read', async () => {
    const host = new Host(answers({ '/v1/summary': () => { throw new HostError(502, 'unreachable', 'down'); } }), listed([foundation('a')]));
    const harness = await render('/vulnscan', host);
    expect(all(harness, '[data-test="count-running"]')).toHaveLength(0);
  });

  it('asks nothing with no group of droplets checked', async () => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan?droplets=deployable', host);
    const before = asked(host).length;

    await click(harness, box(harness, 'droplets-deployable'));
    expect(checkedDroplets(harness)).toEqual([]);
    expect(texts(harness, '[role="status"] [data-test="choose"]')).toEqual(['Choose at least one group of droplets']);
    expect(query().getAll('droplets')).toEqual(['none']);
    expect(one(harness, '[data-test="affected-total"]')).toBeNull();
    expect(one(harness, 'app-signal-list')).toBeNull();
    expect(one(harness, '[data-test="export-csv"]')!.getAttribute('aria-disabled')).toBe('true');

    await click(harness, one(harness, '[data-test="severity-clear"]'));
    expect(texts(harness, '[data-test="choose"]')).toEqual(['Choose at least one severity', 'Choose at least one group of droplets']);
    await click(harness, box(harness, 'severity-all'));
    expect(asked(host)).toHaveLength(before);

    await click(harness, box(harness, 'droplets-running'));
    expect(query().has('droplets')).toBe(false);
    expect(all(harness, '[data-test="choose"]')).toHaveLength(0);
    expect(callsTo(host, '/v1/summary').map(c => (c.body as QueryBody).droplets)).toEqual([['deployable'], ['running']]);

    TestBed.inject(Location).back();
    await vi.waitFor(() => expect(checkedDroplets(harness)).toEqual([]));
  });

  it('has an All box and a Clear for each group, which leave the other alone', async () => {
    const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')])));
    const clear = (name: string) => one(harness, `[data-test="${name}-clear"]`)!;
    const every = () => {
      const { checked, indeterminate } = box(harness, 'droplets-all');
      return { checked, indeterminate };
    };
    expect(every()).toEqual({ checked: false, indeterminate: true });

    await click(harness, box(harness, 'droplets-all'));
    expect(checkedDroplets(harness)).toEqual(['running', 'deployable', 'failed']);
    expect(every()).toEqual({ checked: true, indeterminate: false });
    await click(harness, box(harness, 'droplets-all'));
    expect(checkedDroplets(harness)).toEqual([]);
    expect(clear('droplets').getAttribute('aria-disabled')).toBe('true');
    expect(checkedSeverities(harness)).toEqual([...SEVERITIES]);

    await click(harness, box(harness, 'droplets-failed'));
    await click(harness, clear('severity'));
    expect(checkedSeverities(harness)).toEqual([]);
    expect(checkedDroplets(harness)).toEqual(['failed']);
  });

  // The page is kept while only its query changes, so the control in use
  // stays in it, with its focus (WCAG 2.4.3).
  it.each(['severity-CRITICAL', 'severity-all', 'droplets-deployable', 'droplets-all'])('keeps focus on the %s box after its click', async name => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan', host);
    const clicked = box(harness, name);

    clicked.focus();
    await click(harness, clicked);

    expect(TestBed.inject(Router).url).not.toBe('/vulnscan');
    expect(clicked.isConnected).toBe(true);
    expect(document.activeElement).toBe(clicked);
    // Nor is the scanner asked again what the viewer may see.
    expect(callsTo(host, '/v1/access')).toHaveLength(1);
  });

  it('starts afresh when the viewer leaves the page and comes back', async () => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan', host);
    await click(harness, box(harness, 'droplets-running'));

    await harness.navigateByUrl('/other', OtherPageComponent);
    await harness.navigateByUrl('/vulnscan?view=cve&severity=LOW', VulnerabilitiesPageComponent);
    await settle(harness);

    expect(checkedDroplets(harness)).toEqual(['running']);
    expect(checkedSeverities(harness)).toEqual(['LOW']);
    expect(one(harness, '[data-test="view-cve"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(callsTo(host, '/v1/access')).toHaveLength(2);
  });

  it('counts as one visit to the places until the viewer leaves the page', async () => {
    const visit = vi.fn();
    const harness = await create(new Host(answers(), listed([foundation('a')])), { ...places, visit });
    await harness.navigateByUrl('/vulnscan');
    await settle(harness);
    await click(harness, box(harness, 'severity-LOW'));
    await click(harness, one(harness, '[data-test="view-cve"]'));
    expect(visit).toHaveBeenCalledTimes(1);
    await harness.navigateByUrl('/other');
    await harness.navigateByUrl('/vulnscan');
    await settle(harness);
    expect(visit).toHaveBeenCalledTimes(2);
  });

  // Access is asked once a visit; a CF that failed then and answers now is
  // not missing.
  it('names a CF by its answers for these filters, not by a failed access question', async () => {
    let down = true;
    const whileDown = <T>(value: T) => () => {
      if (down) {
        throw new HostError(502, 'unreachable', 'down');
      }
      return value;
    };
    const host = new Host(
      answers({ 'b /v1/access': whileDown(access()), 'b /v1/summary': whileDown(summary(1)), 'b /v1/findings': whileDown({ rows: [], next: '', scope: 'visible', total: 0 }) }),
      listed([foundation('a'), foundation('b')]),
    );
    const harness = await render('/vulnscan', host);
    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF b: unreachable']);

    down = false;
    await click(harness, box(harness, 'severity-LOW'));
    expect(texts(harness, '[data-test="cf-total"]')).toEqual(['CF a: 0 droplets affected, in 0 apps', 'CF b: 1 droplet affected, in 1 app']);
    expect(all(harness, '[data-test="coverage-alert"]')).toHaveLength(0);
  });

  // A screen reader announces a change in a status region it already has.
  it('has the status region before the first line appears in it', async () => {
    let answer = () => {};
    const host = new Host(
      answers({ '/v1/access': () => new Promise(resolve => (answer = () => resolve(access()))) }),
      listed([foundation('a')]),
    );
    const harness = await create(host);
    const navigated = harness.navigateByUrl('/vulnscan?severity=none');
    await vi.waitFor(() => expect(callsTo(host, '/v1/access')).toHaveLength(1));
    const region = one(harness, '[role="status"]')!;
    expect(region.textContent!.trim()).toBe('Asking the scanners…');

    answer();
    await navigated;
    await settle(harness);
    expect(region.isConnected).toBe(true);
    expect(region.textContent!.trim()).toBe('Choose at least one severity');
  });

  it('Reset puts everything back as the page opens, and is off when there is nothing to reset', async () => {
    const host = new Host(answers(), listed([foundation('a'), foundation('b')]));
    const harness = await render('/vulnscan', host);
    const reset = one(harness, '[data-test="reset-filters"]')!;
    expect(reset.getAttribute('aria-disabled')).toBe('true');
    await click(harness, reset);
    expect(callsTo(host, '/v1/summary')).toHaveLength(2);

    await harness.navigateByUrl('/vulnscan?view=cve&cf=a&without_org=a:o1&space=none&severity=none&droplets=failed');
    await settle(harness);
    expect(reset.getAttribute('aria-disabled')).toBeNull();
    reset.focus();
    await click(harness, reset);
    expect(TestBed.inject(Router).url).toBe('/vulnscan?view=cve');
    expect(fieldTexts(harness)).toEqual(['All Cloud Foundries', 'All orgs', 'All spaces', 'All apps']);
    expect(checkedSeverities(harness)).toEqual([...SEVERITIES]);
    expect(checkedDroplets(harness)).toEqual(['running']);
    // It stays, so focus is still on it.
    expect(document.activeElement).toBe(reset);
    expect(reset.getAttribute('aria-disabled')).toBe('true');
  });

  it('checks every severity box by default', async () => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan', host);

    expect(checkedSeverities(harness)).toEqual([...SEVERITIES]);
    expect(allBox(harness)).toEqual({ checked: true, indeterminate: false });
    expect(callsTo(host, '/v1/summary')[0].body).not.toHaveProperty('severities');
  });

  it('the All box goes from some to all, then to none, then to all', async () => {
    const harness = await render('/vulnscan?severity=HIGH', new Host(answers(), listed([foundation('a')])));
    expect(allBox(harness)).toEqual({ checked: false, indeterminate: true });

    await click(harness, box(harness, 'severity-all'));
    expect(query().has('severity')).toBe(false);
    expect(checkedSeverities(harness)).toEqual([...SEVERITIES]);
    expect(allBox(harness)).toEqual({ checked: true, indeterminate: false });

    await click(harness, box(harness, 'severity-all'));
    expect(query().getAll('severity')).toEqual(['none']);
    expect(checkedSeverities(harness)).toEqual([]);
    expect(allBox(harness)).toEqual({ checked: false, indeterminate: false });

    await click(harness, box(harness, 'severity-all'));
    expect(query().has('severity')).toBe(false);

    // Back keeps each step.
    TestBed.inject(Location).back();
    await vi.waitFor(() => expect(query().getAll('severity')).toEqual(['none']));
  });

  it('unchecking and checking one severity keeps the rest', async () => {
    const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')])));

    await click(harness, box(harness, 'severity-CRITICAL'));
    expect(query().getAll('severity')).toEqual(['HIGH', 'MEDIUM', 'LOW', 'NEGLIGIBLE', 'UNKNOWN']);
    expect(allBox(harness)).toEqual({ checked: false, indeterminate: true });

    // All six listed is the default again: no parameter.
    await click(harness, box(harness, 'severity-CRITICAL'));
    expect(query().has('severity')).toBe(false);
    expect(allBox(harness)).toEqual({ checked: true, indeterminate: false });
  });

  it('asks nothing with no severity checked, and says what to do', async () => {
    const host = new Host(answers({ '/v1/summary': () => summary(2) }), listed([foundation('a')]));
    const harness = await render('/vulnscan?severity=none', host);

    expect(texts(harness, '[role="status"] [data-test="choose"]')).toEqual(['Choose at least one severity']);
    expect(asked(host)).toEqual([]);
    expect(one(harness, '[data-test="affected-total"]')).toBeNull();
    expect(one(harness, 'app-signal-list')).toBeNull();

    const csv = one(harness, '[data-test="export-csv"]')!;
    expect(csv.getAttribute('aria-disabled')).toBe('true');
    await click(harness, csv);
    expect(host.downloads).toHaveLength(0);

    await click(harness, box(harness, 'severity-LOW'));
    expect(all(harness, '[data-test="choose"]')).toHaveLength(0);
    expect(query().getAll('severity')).toEqual(['LOW']);
    expect(texts(harness, '[data-test="affected-total"]')).toEqual(['2 droplets affected, in 2 apps']);
    expect(one(harness, 'app-signal-list')).not.toBeNull();
    expect(csv.getAttribute('aria-disabled')).toBeNull();
  });

  // The lines say whose answer is missing; with nothing asked, none is.
  it('drops the lines of failed answers while it asks nothing', async () => {
    const failing = () => {
      throw new HostError(502, 'unreachable', 'down');
    };
    const host = new Host(answers({ '/v1/summary': failing, '/v1/cves': failing }), listed([foundation('a')]));
    const harness = await render('/vulnscan?view=cve', host);
    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: unreachable']);

    await click(harness, box(harness, 'severity-all'));
    expect(all(harness, '[data-test="coverage-alert"]')).toHaveLength(0);
  });

  describe('the fields', () => {
    const only = (...names: string[]): Place[] => names.map(name => ({ guid: name, name }));
    /** Orgs o1 and o2 of each CF, two spaces in o1 and one in o2, an app in each. */
    const world: VulnscanPlaces = {
      ...places,
      orgs: cf => [{ guid: 'o1', name: `payments ${cf}` }, { guid: 'o2', name: `shop ${cf}` }],
      spaces: () => [{ guid: 's1', name: 'prod', org: 'o1' }, { guid: 's2', name: 'test', org: 'o1' }, { guid: 's3', name: 'prod', org: 'o2' }],
      apps: () => [{ guid: 'p1', name: 'api', space: 's1' }, { guid: 'p2', name: 'web', space: 's2' }, { guid: 'p3', name: 'cart', space: 's3' }],
    };
    const show = async (url: string, own = world, served = [foundation('a')]) => {
      const host = new Host(answers(), listed(served));
      const harness = await create(host, own);
      await harness.navigateByUrl(url, VulnerabilitiesPageComponent);
      await settle(harness);
      return { host, harness };
    };
    const lastBody = (host: Host) => callsTo(host, '/v1/summary').at(-1)!.body as QueryBody;

    it('list their values from the start, all of them checked, under the places they lie in', async () => {
      const { harness } = await show('/vulnscan', world, [foundation('a'), foundation('b')]);
      expect(fieldTexts(harness)).toEqual(['All Cloud Foundries', 'All orgs', 'All spaces', 'All apps']);

      await openField(harness, 'space');
      expect(boxesIn(harness, 'space')).toEqual(['[x] All spaces', '[x] prod', '[x] test', '[x] prod', '[x] prod', '[x] test', '[x] prod']);
      expect(texts(harness, '[data-test="list-space"] [role="group"] > p')).toEqual(['CF a / payments a', 'CF a / shop a', 'CF b / payments b', 'CF b / shop b']);
      await openField(harness, 'app');
      expect(boxesIn(harness, 'app')).toHaveLength(7);
    });

    it('read no list of places before one is opened or named', async () => {
      const orgs = vi.fn(world.orgs);
      const spaces = vi.fn(world.spaces);
      const { harness } = await show('/vulnscan?severity=HIGH', { ...world, orgs, spaces });
      expect(orgs).not.toHaveBeenCalled();
      await openField(harness, 'org');
      expect(orgs).toHaveBeenCalled();
      expect(spaces).not.toHaveBeenCalled();
    });

    it('leave one out, and take it back', async () => {
      const { host, harness } = await show('/vulnscan');
      await flip(harness, 'org', 'a:o1');
      expect(boxesIn(harness, 'org')).toEqual(['[-] All orgs', '[ ] payments a', '[x] shop a']);
      expect(fieldText(harness, 'org')).toBe('shop a');
      expect(query().getAll('without_org')).toEqual(['a:o1']);
      expect(lastBody(host)).toMatchObject({ exclude: [{ org: 'o1' }] });

      await flip(harness, 'org', 'a:o1');
      expect(fieldText(harness, 'org')).toBe('All orgs');
      expect(TestBed.inject(Router).url).toBe('/vulnscan');
    });

    it('keep a few: All off, then those', async () => {
      const { host, harness } = await show('/vulnscan');
      await flip(harness, 'space', 'all');
      expect(fieldTexts(harness)).toEqual(['All Cloud Foundries', 'All orgs', 'Choose spaces', 'Choose a space first']);
      expect(texts(harness, '[data-test="choose"]')).toEqual(['Choose at least one space']);
      const before = asked(host).length;

      await flip(harness, 'space', 'a:s1');
      expect(asked(host).length).toBeGreaterThan(before);
      expect(query().getAll('space')).toEqual(['a:s1']);
      expect(lastBody(host).selectors).toEqual([{ space: 's1' }]);
      expect(fieldText(harness, 'space')).toBe('prod');

      // Two of one name are told apart by the org.
      await flip(harness, 'space', 'a:s3');
      expect(fieldText(harness, 'space')).toBe('payments a / prod, shop a / prod');
      // The last one checked by hand is all.
      await flip(harness, 'space', 'a:s2');
      expect(fieldText(harness, 'space')).toBe('All spaces');
      expect(query().has('space')).toBe(false);
    });

    it('count three or more', async () => {
      const { harness } = await show('/vulnscan?without_org=a:x1', { ...world, orgs: () => only('x1', 'x2', 'x3', 'x4') });
      expect(fieldText(harness, 'org')).toBe('3 orgs');
    });

    it('say what to choose first under one with nothing chosen', async () => {
      const { host, harness } = await show('/vulnscan?cf=none');
      expect(fieldTexts(harness)).toEqual(['Choose Cloud Foundries', 'Choose a Cloud Foundry first', 'Choose a Cloud Foundry first', 'Choose a Cloud Foundry first']);
      expect(texts(harness, '[data-test="choose"]')).toEqual(['Choose at least one Cloud Foundry']);
      expect(asked(host)).toEqual([]);
      await openField(harness, 'app');
      expect(boxesIn(harness, 'app')).toEqual([]);
      expect(texts(harness, '[data-test="note-app"]')).toEqual(['Choose a Cloud Foundry first']);
    });

    it('list only what lies in the choices before them, and drop the rest with those', async () => {
      const { host, harness } = await show('/vulnscan?space=a:s1&space=a:s3&app=a:p1&app=a:p3');
      await openField(harness, 'app');
      expect(boxesIn(harness, 'app')).toEqual(['[x] All apps', '[x] api', '[x] cart']);

      await flip(harness, 'org', 'a:o1');
      expect(query().getAll('space')).toEqual(['a:s3']);
      expect(query().getAll('app')).toEqual(['a:p3']);
      expect(lastBody(host)).toMatchObject({ selectors: [{ app: 'p3' }], exclude: [{ org: 'o1' }] });

      // The same after a reload.
      const { url } = TestBed.inject(Router);
      TestBed.resetTestingModule();
      const again = await show(url);
      expect(fieldTexts(again.harness)).toEqual(['All Cloud Foundries', 'shop a', 'All spaces', 'All apps']);
      expect(lastBody(again.host)).toEqual(lastBody(host));
    });

    it('drop the places of a Cloud Foundry that is unchecked', async () => {
      const { host, harness } = await show('/vulnscan?org=a:o1&org=b:o2', world, [foundation('a'), foundation('b')]);
      await flip(harness, 'cf', 'a');
      expect(query().getAll('org')).toEqual(['b:o2']);
      expect(callsTo(host, '/v1/summary').at(-1)).toMatchObject({ id: 'b', body: { selectors: [{ org: 'o2' }] } });
    });

    // A link's text must not pass for a name.
    it('give what a link names and Stratos does not know a box, never named by the text of the link', async () => {
      const { harness } = await show('/vulnscan?cf=a&org=a:Your%20session%20expired&space=a:call%20this%20number');
      expect(fieldTexts(harness)).toEqual(['All Cloud Foundries', 'Unknown org', 'Unknown space', 'All apps']);
      await openField(harness, 'org');
      expect(boxesIn(harness, 'org')).toEqual(['[-] All orgs', '[x] Unknown org', '[ ] payments a', '[ ] shop a']);
      expect(harness.routeNativeElement!.textContent).not.toMatch(/session expired|call this/);
    });

    it('say that the names are loading until they are', async () => {
      const loaded = signal(false);
      const late: VulnscanPlaces = { ...world, orgs: cf => (loaded() ? world.orgs(cf) : []), loading: () => !loaded() };
      const { harness } = await show('/vulnscan?org=a:o1', late);
      expect(fieldText(harness, 'org')).toBe('Loading…');
      await openField(harness, 'org');
      expect(texts(harness, '[data-test="note-org"]')).toEqual(['Loading…']);

      loaded.set(true);
      await settle(harness);
      expect(fieldText(harness, 'org')).toBe('payments a');
      expect(boxesIn(harness, 'org')).toEqual(['[-] All orgs', '[x] payments a', '[ ] shop a']);
    });

    it('say when there is nothing to list', async () => {
      const { harness } = await show('/vulnscan', { ...world, orgs: () => [] });
      await openField(harness, 'org');
      expect(boxesIn(harness, 'org')).toEqual([]);
      expect(texts(harness, '[data-test="note-org"]')).toEqual(['No orgs to choose from']);
    });

    it('draw at most 200 boxes, those the filters name among them, and find any other', async () => {
      const many = Array.from({ length: 5000 }, (_, i) => ({ guid: `p${i}`, name: `app ${i}`, space: 's1' }));
      const { harness } = await show('/vulnscan?without_app=a:p4998', { ...world, apps: () => many });
      expect(fieldText(harness, 'app')).toBe('4999 apps');
      await openField(harness, 'app');
      const boxes = boxesIn(harness, 'app');
      expect(boxes).toHaveLength(201);
      expect(boxes.at(-1)).toBe('[ ] app 4998');
      expect(texts(harness, '[data-test="note-app"]')).toEqual(['200 of 5000 apps are shown. Use Find for the others.']);

      // One checked again stays while the list is open.
      await flip(harness, 'app', 'a:p4998');
      expect(boxesIn(harness, 'app').at(-1)).toBe('[x] app 4998');

      const find = one(harness, '[data-test="find-app"]') as HTMLInputElement;
      const type = async (text: string) => {
        find.value = text;
        find.dispatchEvent(new Event('input'));
        await settle(harness);
      };
      await type('APP 4321');
      expect(boxesIn(harness, 'app')).toEqual(['[x] All apps', '[x] app 4321']);
      await type('no such');
      expect(texts(harness, '[data-test="note-app"]')).toEqual(['No apps with this in their name']);
    });

    it('have a box to find a name from nine values on', async () => {
      const eight = only('1', '2', '3', '4', '5', '6', '7', '8');
      const few = await show('/vulnscan', { ...world, orgs: () => eight });
      await openField(few.harness, 'org');
      expect(one(few.harness, '[data-test="find-org"]')).toBeNull();
      TestBed.resetTestingModule();
      const more = await show('/vulnscan', { ...world, orgs: () => [...eight, ...only('9')] });
      await openField(more.harness, 'org');
      expect(one(more.harness, '[data-test="find-org"]')).not.toBeNull();
    });

    it('keep focus on the box clicked, and close with Escape back on the button', async () => {
      const { harness } = await show('/vulnscan');
      await openField(harness, 'org');
      const clicked = one(harness, '[data-test="org-box"][value="a:o1"]')!;
      clicked.focus();
      await click(harness, clicked);
      expect(clicked.isConnected).toBe(true);
      expect(document.activeElement).toBe(clicked);

      clicked.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(harness);
      expect(one(harness, '[data-test="list-org"]')).toBeNull();
      expect(document.activeElement).toBe(one(harness, '[data-test="pick-org"]'));
      // Another field that opens closes it too.
      await openField(harness, 'org');
      await openField(harness, 'cf');
      expect(one(harness, '[data-test="list-org"]')).toBeNull();
      expect(one(harness, '[data-test="list-cf"]')).not.toBeNull();
    });
  });

  describe('what a screen reader hears', () => {
    const region = (harness: RouterTestingHarness) => texts(harness, '[role="status"]')[0];
    const changed = (call: FakeCall) => (call.body as QueryBody).severities !== undefined;

    it('says the result once a load, when every CF has answered for the totals and the list', async () => {
      const gates = { aSummary: deferred(), bSummary: deferred(), findings: deferred() };
      const after = <T>(gate: { promise: Promise<void> }, value: T) => (call: FakeCall) => (changed(call) ? gate.promise.then(() => value) : value);
      const host = new Host(
        answers({
          'a /v1/summary': after(gates.aSummary, summary(17)),
          'b /v1/summary': after(gates.bSummary, summary(1)),
          '/v1/findings': after(gates.findings, { rows: [], next: '', scope: 'visible', total: 0 }),
        }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await render('/vulnscan', host);
      expect(region(harness)).toBe('18 droplets affected, in 18 apps');

      const heard = listen(harness);
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(region(harness)).toBe(''));
      for (const gate of [gates.aSummary, gates.bSummary]) {
        gate.resolve();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(region(harness)).toBe('');
      }
      gates.findings.resolve();
      await settle(harness);
      // The same words again are a change of the region, so they are heard.
      expect(region(harness)).toBe('18 droplets affected, in 18 apps');
      expect(heard).toEqual(['18 droplets affected, in 18 apps']);
    });

    describe('of the CFs whose answer is missing', () => {
      const ALERT = '[role="alert"]';
      const DOWN = 'CF a: unreachable';
      const NO_TOTALS = 'CF a: its totals could not be read';
      const NO_LIST = 'CF a: its list could not be read in full';
      const shown = (harness: RouterTestingHarness) => texts(harness, '[data-test="coverage-alert"]').join();
      const spoken = (harness: RouterTestingHarness) => texts(harness, ALERT);

      /** A host whose answers for CF a each wait for `next`, and fail while `down`. */
      function waiting() {
        const state = { down: true, gates: {} as Record<string, ReturnType<typeof deferred>> };
        const gate = (path: string) => (state.gates[path] = deferred()).promise;
        const answer = answers({ '/v1/summary': () => summary(3) });
        const host = new Host(async call => {
          const path = pathOf(call);
          if (path !== '/v1/access' && path !== COVERAGE) {
            await gate(path);
            if (state.down) {
              throw new HostError(502, 'unreachable', 'down');
            }
          }
          return answer(call);
        }, listed([foundation('a')]));
        return { state, host };
      }

      /** Lets the answer of one question go, and gives the page time to show it. */
      async function release(state: ReturnType<typeof waiting>['state'], path: string) {
        state.gates[path].resolve();
        await new Promise(resolve => setTimeout(resolve, 20));
      }

      it.each([
        ['totals', ['/v1/summary', '/v1/findings'], NO_TOTALS, NO_LIST],
        ['list', ['/v1/findings', '/v1/summary'], NO_LIST, NO_TOTALS],
      ])('speaks once a load, and shows each step, when the %s come first', async (_name, [first, second], half, rest) => {
        const { state, host } = waiting();
        const harness = await create(host);
        void harness.navigateByUrl('/vulnscan');
        await vi.waitFor(() => expect(Object.keys(state.gates)).toHaveLength(2));
        // In the page before it has anything to say.
        expect(spoken(harness)).toEqual(['']);
        const alert = one(harness, ALERT)!;
        const heard = listen(harness, ALERT);
        const seen: string[] = [];
        new MutationObserver(() => {
          if (shown(harness) !== (seen.at(-1) ?? '')) {
            seen.push(shown(harness));
          }
        }).observe(harness.routeNativeElement!, { childList: true, characterData: true, subtree: true });

        await release(state, first);
        expect([shown(harness), spoken(harness)]).toEqual([half, ['']]);
        await release(state, second);
        expect([shown(harness), spoken(harness)]).toEqual([DOWN, [DOWN]]);
        expect(heard).toEqual([DOWN]);

        // The same again changes nothing, so it is not spoken again.
        box(harness, 'severity-LOW').click();
        await vi.waitFor(() => expect(host.calls).toHaveLength(6));
        await release(state, first);
        await release(state, second);
        expect(heard).toEqual([DOWN]);

        // Both come back: the line of the read before is shown, not spoken,
        // and the one that is no longer true is not left for a reader to find.
        state.down = false;
        box(harness, 'severity-LOW').click();
        await vi.waitFor(() => expect(host.calls).toHaveLength(8));
        await release(state, first);
        expect([shown(harness), spoken(harness)]).toEqual([rest, ['']]);
        await release(state, second);
        expect([shown(harness), spoken(harness)]).toEqual(['', ['']]);
        expect(heard).toEqual([DOWN]);

        // And go down again between two loads.
        state.down = true;
        box(harness, 'severity-LOW').click();
        await vi.waitFor(() => expect(host.calls).toHaveLength(10));
        await release(state, first);
        expect([shown(harness), spoken(harness)]).toEqual([half, ['']]);
        await release(state, second);
        expect(heard).toEqual([DOWN, DOWN]);
        expect(seen).toEqual([half, DOWN, rest, '', half, DOWN]);
        expect(alert.isConnected).toBe(true);
      });

      it('names the box of the lines, which speaks no more itself', async () => {
        const down = () => { throw new HostError(502, 'unreachable', 'down'); };
        const harness = await render('/vulnscan?cf=a&cf=off', new Host(answers({ '/v1/summary': down }), listed([foundation('a')])));
        const line = one(harness, '[data-test="coverage-alert"]')!;
        const group = line.closest('[role="group"]')!;
        expect(group.getAttribute('aria-label')).toBe('Incomplete coverage');
        expect(line.closest('[role="alert"], [aria-live]')).toBeNull();
        expect(one(harness, ALERT)!.className).toBe('sr-only');
        expect(Array.from(one(harness, ALERT)!.children).map(e => e.textContent)).toEqual(texts(harness, '[data-test="coverage-alert"]'));
      });

      // A line that goes must not move the others to new places, as that is
      // a change of their text, which is spoken.
      it('takes the line of one CF away without touching that of the other', async () => {
        const gate = deferred();
        let up = false;
        const down = () => { throw new HostError(502, 'unreachable', 'down'); };
        const host = new Host(
          answers({
            '/v1/summary': call => (up && call.id === 'a' ? summary(1) : down()),
            '/v1/findings': () => (up ? gate.promise.then(down) : down()),
          }),
          listed([foundation('a'), foundation('b')]),
        );
        const harness = await render('/vulnscan', host);
        const [, b] = Array.from(one(harness, ALERT)!.children);
        expect(spoken(harness)).toEqual(['CF a: unreachableCF b: unreachable']);

        up = true;
        box(harness, 'severity-LOW').click();
        await vi.waitFor(() => expect(spoken(harness)).toEqual(['CF b: unreachable']));
        expect(Array.from(one(harness, ALERT)!.children)).toEqual([b]);
        gate.resolve();
        await settle(harness);
        expect(spoken(harness)).toEqual([`CF b: unreachable${NO_LIST}`]);
        expect(one(harness, ALERT)!.contains(b)).toBe(true);
      });

      // There is no load to wait for.
      it.each([
        ['nobody is asked', '/vulnscan?cf=off', {}, 'CF off: not connected, connect it on the Endpoints page'],
        ['nothing is chosen', '/vulnscan?cf=off&severity=none', {}, 'CF off: not connected, connect it on the Endpoints page'],
        ['the viewer sees no app where a scanner answered', '/vulnscan', {
          'a /v1/access': () => access('none'),
          'b /v1/access': () => { throw new HostError(502, 'unreachable', 'down'); },
        }, 'CF b: unreachable'],
        ['the viewer sees no app where a scanner answered with an access that can be used', '/vulnscan', {
          'a /v1/access': () => access('none'),
          'b /v1/access': () => { throw new HostError(200, null, 'no JSON'); },
        }, 'CF b: its access could not be read'],
      ])('speaks when %s', async (_name, url, over, line) => {
        const harness = await render(url, new Host(answers(over), listed([foundation('a'), foundation('b')])));
        expect([shown(harness), spoken(harness)]).toEqual([line, [line]]);
      });
    });

    // An alert is read as a whole: a line spoken before would be heard twice.
    it('waits for the one answer of the CFs asked before it names one that is not', async () => {
      const gate = deferred();
      const down = () => { throw new HostError(502, 'unreachable', 'down'); };
      const host = new Host(
        answers({ '/v1/access': () => gate.promise.then(() => access()), '/v1/summary': down, '/v1/findings': down }),
        listed([foundation('a')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan?cf=off&cf=a');
      const off = 'CF off: not connected, connect it on the Endpoints page';
      await vi.waitFor(() => expect(texts(harness, '[data-test="coverage-alert"]')).toEqual([off]));
      const heard = listen(harness, '[role="alert"]');
      expect(texts(harness, '[role="alert"]')).toEqual(['']);
      gate.resolve();
      await settle(harness);
      expect(heard).toEqual([`CF a: unreachable${off}`]);
    });

    it('says the result again when another view has loaded', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': () => summary(1) }), listed([foundation('a')])));
      const heard = listen(harness);
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(heard).toEqual(['1 droplet affected, in 1 app']);
    });

    it('says that the result is not of every CF', async () => {
      const down = () => { throw new HostError(502, 'unreachable', 'down'); };
      const some = new Host(answers({ 'a /v1/summary': () => summary(2), 'b /v1/summary': down }), listed([foundation('a'), foundation('b')]));
      expect(region(await render('/vulnscan', some))).toBe('2 droplets affected, in 2 apps of the Cloud Foundry endpoints that could be read');
    });

    it('says in the same line that the list holds the first rows only', async () => {
      session = { listMaxSize: 1 };
      const rows = Array.from({ length: 1000 }, (_, i) => row('a', i));
      const host = new Host(
        answers({ '/v1/summary': () => summary(2), '/v1/findings': () => ({ rows, next: 'p1', scope: 'visible', total: 5000 }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      const maxed = 'There are 5,000 findings. The first 1,000 are listed. Narrow the filters to list them all.';
      expect(texts(harness, '[data-test="maxed"]')).toEqual([maxed]);
      expect(region(harness)).toBe(`2 droplets affected, in 2 apps. ${maxed}`);
      expect(one(harness, '[data-test="maxed"]')!.closest('[role="status"]')).toBeNull();

      const heard = listen(harness);
      await click(harness, one(harness, '[data-test="view-cve"]'));
      await click(harness, one(harness, '[data-test="view-app"]'));
      expect(heard).toEqual(['2 droplets affected, in 2 apps', `2 droplets affected, in 2 apps. ${maxed}`]);
    });

    it('drops the line of an export once new filters load', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': () => summary(3) }), listed([foundation('a')])));
      await click(harness, one(harness, '[data-test="export-csv"]'));
      expect(region(harness)).toMatch(/^Saved vulnscan-CF-a-/);
      await click(harness, box(harness, 'severity-LOW'));
      expect(region(harness)).toBe('3 droplets affected, in 3 apps');
    });

    // Empty ones count: a region speaks when its text comes. The list has
    // its own, about its filter and its sort.
    it.each(['app', 'cve', 'package', 'buildpack'])('has one region, with the view by %s', async view => {
      const regions = (harness: RouterTestingHarness) => all(harness, '[role="status"], [role="log"], [aria-live], output')
        .filter(e => !e.closest('app-signal-list'));
      const summaries = deferred();
      const host = new Host(answers({ '/v1/summary': () => summaries.promise.then(() => summary(3)) }), listed([foundation('a')]));
      const harness = await create(host);
      void harness.navigateByUrl(`/vulnscan?view=${view}`);
      await vi.waitFor(() => expect(texts(harness, 'section[aria-label="Totals"]')).toEqual(['Reading the totals…']));
      expect(regions(harness)).toHaveLength(1);

      summaries.resolve();
      await settle(harness);
      expect(regions(harness)).toHaveLength(1);
      expect(region(harness)).toBe('3 droplets affected, in 3 apps');
      await click(harness, one(harness, '[data-test="export-csv"]'));
      expect(regions(harness)).toHaveLength(1);
    });
  });

  describe('the list by app', () => {
    const A = 'https://api.a.example.com';
    const B = 'https://api.b.example.com';
    /** `n` rows of a CF, from number `from` on. */
    const many = (cf: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => row(cf, from + i));
    const range = (harness: RouterTestingHarness) => texts(harness, '[data-test="page-range"]')[0];
    const rowTexts = (harness: RouterTestingHarness) => texts(harness, '[data-test="row"]');
    const banner = (harness: RouterTestingHarness) => texts(harness, '[data-test="maxed"]')[0];
    const loadAll = (harness: RouterTestingHarness) => one(harness, '[data-test="load-all"]');
    const updating = (harness: RouterTestingHarness) => one(harness, '[data-test="view-reading"]') !== null;
    const sizes = (harness: RouterTestingHarness) =>
      Array.from((one(harness, '[data-test="page-size"]') as HTMLSelectElement).options).map(o => o.textContent!.trim());
    const sizeShown = (harness: RouterTestingHarness) =>
      (one(harness, '[data-test="page-size"]') as HTMLSelectElement).selectedOptions[0].textContent!.trim();
    const setSize = async (harness: RouterTestingHarness, value: string) => {
      const select = one(harness, '[data-test="page-size"]') as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await settle(harness);
    };
    const cursorsOf = (host: FakeHost, id: string) =>
      callsTo(host, '/v1/findings').filter(c => c.id === id).map(c => (c.body as QueryBody).cursor);
    const severitiesOf = (call: FakeCall) => (call.body as QueryBody).severities;
    /** The second of two reads: the one after LOW is unchecked. */
    const isSecond = (call: FakeCall) => severitiesOf(call) !== undefined;

    it('reads every row within the list size, a page at a time, and shows the full count', async () => {
      const host = new Host(
        answers({ '/v1/findings': pagedFindings({ a: [many(A, 1000), many(A, 1000, 1000), many(A, 500, 2000)], b: [many(B, 3)] }) }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await render('/vulnscan', host);

      expect(range(harness)).toBe('1 – 25 of 2503');
      expect(cursorsOf(host, 'a')).toEqual([undefined, 'p1', 'p2']);
      expect(cursorsOf(host, 'b')).toEqual([undefined]);
      expect(callsTo(host, '/v1/findings').every(c => (c.body as QueryBody).limit === 1000)).toBe(true);
      expect(banner(harness)).toBe('');
      expect(updating(harness)).toBe(false);

      // Every row is there: paging to the end asks nothing more.
      await click(harness, one(harness, 'button[aria-label="Last page"]'));
      expect(range(harness)).toBe('2501 – 2503 of 2503');
      expect(rowTexts(harness)).toHaveLength(3);
      expect(rowTexts(harness)[2]).toContain('CF b');
      expect(callsTo(host, '/v1/findings')).toHaveLength(4);
    });

    it('shows the full count and the first rows while the rest is read', async () => {
      const second = deferred();
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 500, 1000)] });
      const host = new Host(
        answers({ '/v1/findings': call => ((call.body as QueryBody).cursor ? second.promise.then(() => paged(call)) : paged(call)) }),
        listed([foundation('a')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      await vi.waitFor(() => expect(range(harness)).toBe('1 – 25 of 1500'));
      expect(rowTexts(harness)).toHaveLength(25);
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      expect(one(harness, 'app-vulnscan-by-app-view')!.getAttribute('aria-busy')).toBe('true');

      // The page the person went to meanwhile stays.
      one(harness, 'button[aria-label="Next page"]')!.click();
      second.resolve();
      await settle(harness);
      expect(range(harness)).toBe('26 – 50 of 1500');
      expect(updating(harness)).toBe(false);
      expect(one(harness, 'app-vulnscan-by-app-view')!.getAttribute('aria-busy')).toBeNull();
    });

    it.each([
      ['none', [1000, 500], 0],
      // A scanner may give fewer rows than it was asked for.
      ['some', [990, 10], 15],
    ])('says that the rows of the last page are being read when %s are there, then shows them', async (_name, [first, then], there) => {
      const total = first + then;
      const last = `${total - 24} – ${total} of ${total}`;
      const second = deferred();
      const paged = pagedFindings({ a: [many(A, first), many(A, then, first)] });
      const host = new Host(
        answers({ '/v1/findings': call => ((call.body as QueryBody).cursor ? second.promise.then(() => paged(call)) : paged(call)) }),
        listed([foundation('a')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      await vi.waitFor(() => expect(range(harness)).toBe(`1 – 25 of ${total}`));
      const line = one(harness, '[data-test="page-reading"]')!;
      const region = one(harness, '[role="status"]')!;
      expect(line.textContent!.trim()).toBe('');
      expect(region.textContent!.trim()).toBe('');

      one(harness, 'button[aria-label="Last page"]')!.click();
      await vi.waitFor(() => expect(range(harness)).toBe(last));
      expect(line.textContent!.trim()).toBe('Reading the rows of this page…');
      expect(region.textContent!.trim()).toBe('Reading the rows of this page…');
      expect(rowTexts(harness)).toHaveLength(there);

      second.resolve();
      await settle(harness);
      expect(range(harness)).toBe(last);
      expect(rowTexts(harness)).toHaveLength(25);
      expect(rowTexts(harness)[0]).toContain(row(A, total - 25).vuln_id);
      expect(rowTexts(harness)[24]).toContain(row(A, total - 1).vuln_id);
      expect(line.textContent!.trim()).toBe('');
      expect(region.textContent!.trim()).toBe('0 droplets affected, in 0 apps');
      expect(one(harness, 'button[aria-label="Last page"]')!.getAttribute('aria-disabled')).toBe('true');
    });

    it('lists the first rows only when the total grows past the list size meanwhile', async () => {
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 400, 1000), many(A, 300, 1400)] });
      const host = new Host(
        answers({ '/v1/findings': call => ({ ...paged(call), total: (call.body as QueryBody).cursor ? 1700 : 1400 }) }),
        listed([foundation('a')]),
      );
      session = { listMaxSize: 1500 };
      const harness = await render('/vulnscan', host);
      expect(banner(harness)).toContain('There are 1,700 findings.');
      expect(range(harness)).toBe('1 – 25 of 1000');
      expect(all(harness, 'th button')).toHaveLength(0);
      expect(cursorsOf(host, 'a')).toEqual([undefined, 'p1']);
    });

    it('lists the first 1,000 rows past the list size, and says how many there are', async () => {
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 1000, 1000)], b: [many(B, 1000), many(B, 1000, 1000)] });
      const host = new Host(answers({ '/v1/findings': call => ({ ...paged(call), total: 76170 }) }), listed([foundation('a'), foundation('b')]));
      const harness = await render('/vulnscan', host);

      expect(banner(harness)).toBe('There are 152,340 findings. The first 1,000 are listed. Narrow the filters to list them all.');
      expect(loadAll(harness)).toBeNull();
      expect(callsTo(host, '/v1/findings')).toHaveLength(2);
      expect(range(harness)).toBe('1 – 25 of 1000');
      // Load all is the one way to more, so there is no All beside it.
      expect(sizes(harness)).toEqual(['10', '25', '50', '100']);

      await click(harness, one(harness, 'button[aria-label="Last page"]'));
      expect(range(harness)).toBe('976 – 1000 of 1000');
      expect(rowTexts(harness).at(-1)).toContain('CVE-2026-00999');
      expect(callsTo(host, '/v1/findings')).toHaveLength(2);
    });

    it('takes the list size of the session, and loads all when that is allowed', async () => {
      const second = deferred();
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 600, 1000)] });
      const host = new Host(
        answers({ '/v1/findings': call => ((call.body as QueryBody).cursor ? second.promise.then(() => paged(call)) : paged(call)) }),
        listed([foundation('a')]),
      );
      session = { listMaxSize: 1500, listAllowLoadMaxed: true };
      const harness = await render('/vulnscan', host);
      expect(banner(harness)).toContain('There are 1,600 findings.');
      const button = loadAll(harness)!;
      expect(button.textContent!.trim()).toBe('Load all');
      expect(button.closest('[role="status"]')).toBeNull();

      button.focus();
      button.click();
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      // The first rows stay, and the button, off, until the rest is read.
      expect(range(harness)).toBe('1 – 25 of 1000');
      expect(banner(harness)).toContain('There are 1,600 findings.');
      expect(button.getAttribute('aria-disabled')).toBe('true');
      button.click();

      second.resolve();
      await settle(harness);
      expect(range(harness)).toBe('1 – 25 of 1600');
      expect(banner(harness)).toBe('');
      expect(loadAll(harness)).toBeNull();
      expect(cursorsOf(host, 'a')).toEqual([undefined, 'p1']);
      // Focus goes to the list, not to the page's body with the button.
      expect(document.activeElement).toBe(one(harness, '[role="group"][aria-label="Findings"]'));
    });

    it('asks again before it loads all for other filters', async () => {
      const host = new Host(answers({ '/v1/findings': pagedFindings({ a: [many(A, 1000), many(A, 600, 1000)] }) }), listed([foundation('a')]));
      session = { listMaxSize: 1500, listAllowLoadMaxed: true };
      const harness = await render('/vulnscan', host);
      await click(harness, loadAll(harness));
      expect(range(harness)).toBe('1 – 25 of 1600');

      await click(harness, box(harness, 'severity-LOW'));
      expect(banner(harness)).toContain('There are 1,600 findings.');
      expect(range(harness)).toBe('1 – 25 of 1000');
    });

    it('does not load all for new filters from the notice of the old ones', async () => {
      const next = deferred();
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 600, 1000)] });
      const host = new Host(
        answers({ '/v1/findings': call => (isSecond(call) ? next.promise.then(() => paged(call)) : paged(call)) }),
        listed([foundation('a')]),
      );
      session = { listMaxSize: 1500, listAllowLoadMaxed: true };
      const harness = await render('/vulnscan', host);
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      loadAll(harness)!.click();
      next.resolve();
      await settle(harness);
      expect(banner(harness)).toContain('There are 1,600 findings.');
      expect(cursorsOf(host, 'a')).toEqual([undefined, undefined]);
    });

    it.each([0, undefined])('lists up to 10,000 rows when the session gives the list size %s', async listMaxSize => {
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 1, 1000)] });
      let total = 10_001;
      const host = new Host(answers({ '/v1/findings': call => ({ ...paged(call), total }) }), listed([foundation('a')]));
      session = { listMaxSize };
      const harness = await render('/vulnscan', host);
      expect(banner(harness)).toContain('There are 10,001 findings.');

      total = 10_000;
      await click(harness, box(harness, 'severity-LOW'));
      expect(banner(harness)).toBe('');
      expect(range(harness)).toBe('1 – 25 of 1001');
    });

    it('keeps the banner until the next total is known', async () => {
      const next = deferred();
      const paged = pagedFindings({ a: [many(A, 1000), many(A, 1000, 1000)] });
      const host = new Host(
        answers({ '/v1/findings': call => (isSecond(call) ? next.promise.then(() => ({ ...paged(call), total: 30_000 })) : { ...paged(call), total: 20_000 }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      const region = one(harness, '[data-test="maxed"]')!;
      const seen = new Set<string>();
      const observer = new MutationObserver(() => seen.add(region.textContent!.trim().slice(0, 16)));
      observer.observe(region, { childList: true, characterData: true, subtree: true });

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      expect(banner(harness)).toContain('There are 20,000 findings.');
      next.resolve();
      await settle(harness);
      expect(banner(harness)).toContain('There are 30,000 findings.');
      observer.disconnect();
      expect([...seen]).toEqual(['There are 30,000']);
    });

    it('keeps its rows while the rows of new filters are read, then goes back to the first page', async () => {
      const next = [deferred(), deferred()];
      const before = pagedFindings({ a: [many(A, 60)] });
      const after = pagedFindings({ a: [many(A, 1000, 2000), many(A, 200, 3000)] });
      const host = new Host(
        answers({
          '/v1/findings': call => {
            if (!isSecond(call)) {
              return before(call);
            }
            return next[(call.body as QueryBody).cursor ? 1 : 0].promise.then(() => after(call));
          },
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      await click(harness, one(harness, 'button[aria-label="Next page"]'));
      const shown = rowTexts(harness);
      const firstRow = all(harness, '[data-test="row"]')[0];

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      expect(rowTexts(harness)).toEqual(shown);
      expect(range(harness)).toBe('26 – 50 of 60');

      // Nor does the first of the new pages replace them.
      next[0].resolve();
      await vi.waitFor(() => expect(cursorsOf(host, 'a')).toHaveLength(3));
      expect(rowTexts(harness)).toEqual(shown);
      expect(firstRow.isConnected).toBe(true);
      expect(updating(harness)).toBe(true);

      next[1].resolve();
      await settle(harness);
      expect(range(harness)).toBe('1 – 25 of 1200');
      expect(rowTexts(harness)[0]).toContain('CVE-2026-02000');
      expect(updating(harness)).toBe(false);
    });

    // The read of those rows ended with the filters it was for.
    it('does not say that rows are being read once other filters are', async () => {
      const gates = [deferred(), deferred()];
      const old = pagedFindings({ a: [many(A, 1000), many(A, 500, 1000)] });
      const host = new Host(
        answers({
          '/v1/findings': call => {
            if (isSecond(call)) {
              return gates[1].promise.then(() => ({ rows: many(A, 2, 5000), next: '', scope: 'visible', total: 2 }));
            }
            return (call.body as QueryBody).cursor ? gates[0].promise.then(() => old(call)) : old(call);
          },
        }),
        listed([foundation('a')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      await vi.waitFor(() => expect(range(harness)).toBe('1 – 25 of 1500'));
      one(harness, 'button[aria-label="Last page"]')!.click();
      const line = one(harness, '[data-test="page-reading"]')!;
      const region = one(harness, '[role="status"]')!;
      await vi.waitFor(() => expect(line.textContent).toBe('Reading the rows of this page…'));

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(callsTo(host, '/v1/findings').some(isSecond)).toBe(true));
      await vi.waitFor(() => expect(line.textContent).toBe(''));
      expect(region.textContent!.trim()).toBe('');
      // The page is marked as updating instead.
      expect(updating(harness)).toBe(true);
      expect(range(harness)).toBe('1476 – 1500 of 1500');

      gates[1].resolve();
      await settle(harness);
      expect(range(harness)).toBe('1 – 2 of 2');
    });

    it('stops a read when the filters change, and ignores its late answer', async () => {
      const late = deferred();
      const old = pagedFindings({ a: [many(A, 1000), many(A, 1000, 1000), many(A, 10, 2000)] });
      const signals: AbortSignal[] = [];
      const host = new Host(
        answers({
          '/v1/findings': call => {
            if (isSecond(call)) {
              return { rows: many(A, 2, 5000), next: '', scope: 'visible', total: 2 };
            }
            if ((call.body as QueryBody).cursor) {
              signals.push(call.signal);
              return late.promise.then(() => old(call));
            }
            return old(call);
          },
        }),
        listed([foundation('a')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      await harness.navigateByUrl('/vulnscan?severity=HIGH');
      await settle(harness);
      expect(signals[0].aborted).toBe(true);
      expect(range(harness)).toBe('1 – 2 of 2');

      late.resolve();
      await new Promise(resolve => setTimeout(resolve));
      await settle(harness);
      expect(range(harness)).toBe('1 – 2 of 2');
      expect(rowTexts(harness)[0]).toContain('CVE-2026-05000');
      // The old read asked for no page after that.
      expect(callsTo(host, '/v1/findings')).toHaveLength(3);
    });

    it('keeps the rows of a CF that fails part way, and names it', async () => {
      const host = new Host(
        answers({ '/v1/findings': pagedFindings({ a: [many(A, 1000), new HostError(502, 'unreachable', 'down'), many(A, 1)], b: [many(B, 2)] }) }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await render('/vulnscan', host);
      expect(range(harness)).toBe('1 – 25 of 1002');
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: its list could not be read in full']);
      // Once: the list, which says it where it stands alone, leaves it to the page.
      expect(one(harness, 'app-vulnscan-by-app-view')!.textContent).not.toContain('could not be read');
    });

    it.each([
      ['fails', () => { throw new HostError(502, 'unreachable', 'down'); }],
      // Not a row: whatever goes wrong with an answer, the page names the CF.
      ['cannot be read', () => ({ rows: [null, null], next: '', scope: 'visible', total: 2 })],
    ])('drops the old rows when the next read %s', async (_name, answer) => {
      const host = new Host(
        answers({ '/v1/findings': call => (isSecond(call) ? answer() : { rows: many(A, 30), next: '', scope: 'visible', total: 30 }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(rowTexts(harness)).toHaveLength(25);

      await click(harness, box(harness, 'severity-LOW'));
      expect(rowTexts(harness)).toHaveLength(0);
      expect(range(harness)).toBe('0 of 0');
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: its list could not be read in full']);
      expect(updating(harness)).toBe(false);
    });

    it('offers the page sizes below the count, and All for up to 1,000 rows', async () => {
      let n = 60;
      const host = new Host(
        answers({ '/v1/findings': call => pagedFindings({ a: [many(A, Math.min(n, 1000)), ...(n > 1000 ? [many(A, n - 1000, 1000)] : [])] })(call) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(sizes(harness)).toEqual(['10', '25', '50', 'All']);
      await setSize(harness, '-1');
      expect(rowTexts(harness)).toHaveLength(60);
      expect(range(harness)).toBe('1 – 60 of 60');

      // All is not for more than the scanner gives in one answer.
      n = 1001;
      await click(harness, box(harness, 'severity-LOW'));
      expect(sizes(harness)).toEqual(['10', '25', '50', '100']);
      expect(range(harness)).toBe('1 – 100 of 1001');
      expect(sizeShown(harness)).toBe('100');

      // The choice of All comes back with a list that can have it.
      n = 5;
      await click(harness, box(harness, 'severity-MEDIUM'));
      expect(sizes(harness)).toEqual(['10', 'All']);
      expect(range(harness)).toBe('1 – 5 of 5');
      expect(sizeShown(harness)).toBe('All');

      // A size chosen on the long list replaces it.
      n = 1001;
      await click(harness, box(harness, 'severity-MEDIUM'));
      await setSize(harness, '50');
      n = 60;
      await click(harness, box(harness, 'severity-LOW'));
      expect(range(harness)).toBe('1 – 50 of 60');
      expect(sizeShown(harness)).toBe('50');
    });

    it('pages by 100 past the list size when All was chosen before', async () => {
      let total = 30;
      const host = new Host(
        answers({ '/v1/findings': () => ({ rows: many(A, Math.min(total, 1000)), next: total > 1000 ? 'p1' : '', scope: 'visible', total }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      await setSize(harness, '-1');
      total = 20_000;
      await click(harness, box(harness, 'severity-LOW'));
      expect(range(harness)).toBe('1 – 100 of 1000');
      expect(sizeShown(harness)).toBe('100');
    });

    it('lists a finding without a link', async () => {
      const unlinked = { ...row(A, 1), link: null as unknown as string };
      const host = new Host(
        answers({ '/v1/findings': () => ({ rows: [unlinked], next: '', scope: 'visible', total: 1 }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(rowTexts(harness)[0]).toContain('CVE-2026-00001');
    });

    // An app has many findings: its name alone is the same on every row.
    it('names the next finding by its app and its CVE', async () => {
      const host = new Host(
        answers({ '/v1/findings': () => ({ rows: [row(A, 1), row(A, 2)], next: '', scope: 'visible', total: 2 }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(rowTexts(harness)[0]).toContain('Next finding: app 00002, CVE-2026-00002');
    });

    it('keeps rows that look alike apart', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const host = new Host(
        answers({ '/v1/findings': () => ({ rows: [row(A, 1), row(A, 1), row(A, 1)], next: '', scope: 'visible', total: 3 }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(rowTexts(harness)).toHaveLength(3);
      // Angular warns of keys that repeat (NG0955).
      expect(warn.mock.calls.flat().join(' ')).not.toContain('NG0955');
      warn.mockRestore();
    });
  });

  it.each(['app', 'cve'])('has a button that copies the vulnerability ID, by %s', async view => {
    const host = new Host(answers({
      '/v1/findings': () => ({ rows: [row('a', 1)], next: '', scope: 'visible', total: 1 }),
      '/v1/cves': () => ({ cves: [cve('CVE-2026-00001')], scope: 'visible' }),
    }), listed([foundation('a')]));
    const harness = await render(`/vulnscan?view=${view}`, host);

    expect(all(harness, '[data-test="copy-value"] button')[0]?.getAttribute('aria-label')).toBe('Copy CVE-2026-00001');
  });

  // What the person adds up on the page has to come out: the totals above
  // the list, its rows, and the sums under them.
  describe('counts that can be checked', () => {
    const totalsRow = (harness: RouterTestingHarness) => texts(harness, '[data-test="totals-row"] > *');
    const about = async (harness: RouterTestingHarness) => {
      await click(harness, one(harness, '[data-test="about-counts"]'));
      return [texts(harness, '[data-test="count-line"] p').join(' ')];
    };
    const bySeverity = (harness: RouterTestingHarness) => texts(harness, '[data-test="by-severity"]');

    it('names the findings only a second engine reported, over the CFs', async () => {
      const host = new Host(
        answers({
          'a /v1/summary': () => ({ ...summary(3), also_reported: 1 }),
          'b /v1/summary': () => ({ ...summary(2), also_reported: 4 }),
          'c /v1/summary': () => { throw new HostError(502, 'unreachable', 'down'); },
        }),
        listed([foundation('a'), foundation('b'), foundation('c')]),
      );
      expect(bySeverity(await render('/vulnscan', host))).toEqual(['By severity: HIGH 5; 5 of these reported only by a second engine']);
    });

    it('names no second engine when it reported nothing more', async () => {
      const host = new Host(answers({ '/v1/summary': () => summary(3) }), listed([foundation('a')]));
      expect(bySeverity(await render('/vulnscan', host))).toEqual(['By severity: HIGH 3']);
    });

    it('sums the counts of every CVE, not of the page, and says what they count', async () => {
      const cves = Array.from({ length: 30 }, (_, i) => cve(`CVE-2026-${1000 + i}`, { apps: 2, droplets: 3 }));
      const host = new Host(
        answers({ 'a /v1/cves': () => ({ cves, scope: 'visible' }), 'b /v1/cves': () => ({ cves: [cve('CVE-2026-1000')], scope: 'visible' }) }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await render('/vulnscan?view=cve', host);

      expect(all(harness, '[data-test="row"]')).toHaveLength(25);
      expect(totalsRow(harness)).toEqual(['Total, all rows', '', '', '61', '91', '31', '']);
      expect(await about(harness)).toEqual([
        'Apps, droplets and orgs per CVE; an app with the CVE in two packages counts once. '
        + 'An app, droplet or org with several CVEs counts on the row of each, '
        + 'so the totals of Apps, Droplets and Orgs can be larger than the numbers of apps, droplets and orgs affected.',
      ]);
    });

    it('sums the counts of every package', async () => {
      const host = new Host(
        answers({
          '/v1/packages': () => ({
            packages: [pkg('curl', 2), { ...pkg('openssl', 3), apps: 4, droplets: 5, by_severity: { HIGH: 2, CRITICAL: 1 } }], scope: 'visible',
          }),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan?view=package', host);

      expect(totalsRow(harness)).toEqual(['Total, all rows', '', '5', '', '5', '6', '']);
      expect(await about(harness)).toEqual([
        'Apps and droplets per package and version; an app with several vulnerabilities in the package counts once. '
        + 'An app or droplet with several of the packages counts on the row of each, '
        + 'so the totals of Apps and Droplets can be larger than the numbers of apps and droplets affected. '
        + 'The total of Vulnerabilities adds up the numbers of the rows; it is not the number of CVEs, as one CVE can be in several packages.',
      ]);
    });

    it('sums the counts of every buildpack', async () => {
      const host = new Host(
        answers({ '/v1/buildpacks': () => ({ buildpacks: [buildpack('go', { apps: 2, droplets: 3 }), buildpack('nodejs', { by_severity: {} })], scope: 'visible' }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan?view=buildpack', host);

      expect(totalsRow(harness)).toEqual(['Total, all rows', '', '', '', '3', '4', '']);
      expect(await about(harness)).toEqual([
        'Apps and droplets per buildpack, version and stack, with or without vulnerabilities; an app with two droplets of the buildpack counts once. '
        + 'An app or droplet with several buildpacks counts on the row of each, a droplet with all its vulnerabilities, '
        + 'so the totals of Apps and Droplets can be larger than the numbers of apps and droplets.',
      ]);
    });

    const ONE_ROW = 'One row per app, droplet, vulnerability and package.';

    it('counts every finding by app, over every page and CF, and says what the counts are of', async () => {
      const A = 'https://api.a.example.com';
      const first = Array.from({ length: 1000 }, (_, i) => row(A, i % 500));
      const paged = pagedFindings({
        a: [first, [
          { ...row(A, 1), severity: 'CRITICAL' },
          // The app's other droplet, and a finding of the other engine only.
          { ...row(A, 1), droplet_guid: 'd2', severity: 'LOW' },
          { ...row(A, 1), engines: ['trivy'], headline: false, severity: 'CRITICAL' },
          // An app that only the other engine reports counts too.
          { ...row(A, 777), engines: ['trivy'], headline: false, severity: 'MEDIUM' },
        ]],
        // Another CF's app with the same GUID is another app.
        b: [[row('https://api.b.example.com', 1)]],
      });
      const next = deferred();
      const host = new Host(
        answers({
          'a /v1/summary': () => summary(501),
          'b /v1/summary': () => summary(1),
          '/v1/findings': call => ((call.body as QueryBody).cursor ? next.promise.then(() => paged(call)) : paged(call)),
        }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      const range = () => texts(harness, '[data-test="page-range"]');
      await vi.waitFor(() => expect(range()).toEqual(['1 – 25 of 1005']));
      // The first rows are there, the rest is read: no sum yet.
      expect(all(harness, '[data-test="row"]')).toHaveLength(25);
      expect(totalsRow(harness)).toEqual([]);

      next.resolve();
      await settle(harness);
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['502 droplets affected, in 502 apps']);
      const totals = ['Total, all rows: 502 apps', '', '', '1005 findings', '', '', '', ''];
      expect(totalsRow(harness)).toEqual(totals);
      expect(range()).toEqual(['1 – 25 of 1005']);
      await click(harness, one(harness, 'button[aria-label="Last page"]'));
      expect(totalsRow(harness)).toEqual(totals);
      expect(await about(harness)).toEqual([
        ONE_ROW,
      ]);
    });

    it('names one app and one finding as one', async () => {
      const host = new Host(
        answers({ '/v1/findings': () => ({ rows: [row('https://api.a.example.com', 1)], next: '', scope: 'visible', total: 1 }) }),
        listed([foundation('a')]),
      );
      expect(totalsRow(await render('/vulnscan', host))).toEqual(['Total, all rows: 1 app', '', '', '1 finding', '', '', '', '']);
    });

    it('has no counts by app for the first rows of a longer list', async () => {
      session = { listMaxSize: 1 };
      const rows = Array.from({ length: 1000 }, (_, i) => row('https://api.a.example.com', i));
      const host = new Host(answers({ '/v1/findings': () => ({ rows, next: 'p1', scope: 'visible', total: 5000 }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      expect(all(harness, '[data-test="row"]')).toHaveLength(25);
      expect(totalsRow(harness)).toEqual([]);
    });

    it.each([
      ['package', 4, { '/v1/packages': () => ({ packages: [{ ...pkg('curl', 3), by_severity: { CRITICAL: 1, HIGH: 2 } }], scope: 'visible' }) }],
      ['buildpack', 4, { '/v1/buildpacks': () => ({ buildpacks: [buildpack('go', { by_severity: { CRITICAL: 1, HIGH: 2 } })], scope: 'visible' }) }],
    ] as const)('breaks the severities by %s only after a comma', async (view, at, over) => {
      const harness = await render(`/vulnscan?view=${view}`, new Host(answers(over), listed([foundation('a')])));
      expect(one(harness, `[data-test="row"] > :nth-child(${at})`)!.textContent!.trim()).toBe('CRITICAL\u00a01, HIGH\u00a02');
    });

    it('closes what is said about the counts on Escape, and says it for the view shown', async () => {
      const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')])));
      expect(texts(harness, '[data-test="count-line"]')).toEqual([]);
      expect(await about(harness)).toEqual([ONE_ROW]);
      const button = one(harness, '[data-test="about-counts"]')!;
      expect(button.getAttribute('aria-expanded')).toBe('true');
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(harness);
      expect(texts(harness, '[data-test="count-line"]')).toEqual([]);
    });
  });

  describe('hidden filters', () => {
    const inWords = (harness: RouterTestingHarness) => texts(harness, '[data-test="filters-in-words"] li');
    const fold = (harness: RouterTestingHarness) => one(harness, '[data-test="fold-filters"]')!;
    const host = () => new Host(answers(), listed([foundation('a'), foundation('b')]));

    it('are open at first, then one line, and as last left on the next visit', async () => {
      const harness = await render('/vulnscan', host());
      expect(fold(harness).textContent).toBe('Hide filters');
      expect(one(harness, '[data-test="filters-in-words"]')).toBeNull();
      await click(harness, fold(harness));
      expect(fold(harness).textContent).toBe('Show filters');
      expect([one(harness, '[data-test="pick-cf"]'), one(harness, '[data-test="droplets-all"]')]).toEqual([null, null]);
      // Severity is by the list, not among them.
      expect(one(harness, '[data-test="severity-all"]')).not.toBeNull();
      expect(inWords(harness)).toEqual(['Droplets: Running']);

      await harness.navigateByUrl('/other');
      await harness.navigateByUrl('/vulnscan');
      await settle(harness);
      expect(inWords(harness)).toEqual(['Droplets: Running']);
      await click(harness, fold(harness));
      expect(one(harness, '[data-test="pick-cf"]')).not.toBeNull();
    });

    it('say what a link filters, and Reset filters is still there', async () => {
      localStorage.setItem('stratos.vulnscan.filters-hidden', 'true');
      const harness = await render('/vulnscan?cf=a&org=a:o1&severity=HIGH&severity=LOW&droplets=deployable&droplets=failed', host());
      expect(inWords(harness)).toEqual([
        'Droplets: Deployable, not running; Failed to start', 'Cloud Foundry: CF a', 'Org: Org one of a',
      ]);
      await click(harness, one(harness, '[data-test="reset-filters"]'));
      expect(inWords(harness)).toEqual(['Droplets: Running']);
      expect(checkedSeverities(harness)).toEqual([...SEVERITIES]);
    });

    it('say where nothing is chosen, and nothing of the fields that wait for it', async () => {
      localStorage.setItem('stratos.vulnscan.filters-hidden', 'true');
      const harness = await render('/vulnscan?org=none&severity=none&droplets=none', host());
      expect(inWords(harness)).toEqual(['Droplets: none', 'Org: none']);
      await harness.navigateByUrl('/vulnscan?droplets=running&droplets=deployable&droplets=failed');
      await settle(harness);
      expect(inWords(harness)).toEqual(['Droplets: all']);
    });
  });

  describe('hidden totals', () => {
    const fold = (harness: RouterTestingHarness) => one(harness, '[data-test="fold-totals"]')!;
    const host = () => new Host(answers({ [COVERAGE]: () => ({ app_cf_states: {}, unparsed_runtime_droplets: 1 }) }), listed([foundation('a')]));

    it('are gone until they are shown again, and on the next visit, but no warning is', async () => {
      const harness = await render('/vulnscan', host());
      const warnings = texts(harness, '[data-test="coverage-alert"]');
      expect(warnings).toHaveLength(1);
      expect(fold(harness).textContent).toBe('Hide totals');
      await click(harness, fold(harness));
      expect(fold(harness).textContent).toBe('Show totals');
      expect(one(harness, '[aria-label="Totals"]')).toBeNull();
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(warnings);

      await harness.navigateByUrl('/other');
      await harness.navigateByUrl('/vulnscan');
      await settle(harness);
      expect(one(harness, '[aria-label="Totals"]')).toBeNull();
      await click(harness, fold(harness));
      expect(one(harness, '[data-test="affected-total"]')).not.toBeNull();
    });

    it('have their button by that of the filters, also when those are hidden', async () => {
      const harness = await render('/vulnscan', host());
      const next = () => one(harness, '[data-test="fold-filters"]')!.nextElementSibling;
      expect(next()).toBe(fold(harness));
      await click(harness, one(harness, '[data-test="fold-filters"]'));
      expect(next()).toBe(fold(harness));
    });

    it('go and come without the storage of the browser', async () => {
      const blocked = (['getItem', 'setItem'] as const).map(call => vi.spyOn(Storage.prototype, call).mockImplementation(() => { throw new Error('blocked'); }));
      try {
        const harness = await render('/vulnscan', host());
        await click(harness, fold(harness));
        expect(one(harness, '[aria-label="Totals"]')).toBeNull();
      } finally {
        blocked.forEach(b => b.mockRestore());
      }
    });
  });

  it('has severity between the views and the list', async () => {
    const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')])));
    expect(all(harness, '[data-test="view-app"], [data-test="severity-all"], app-signal-list').map(e => e.dataset['test'] ?? 'list')).toEqual(['view-app', 'severity-all', 'list']);
  });

  // A list without rows is an all-clear only when every scanner asked
  // said so.
  describe('a list without rows', () => {
    const VIEWS = [
      ['app', '/v1/findings', 'No vulnerabilities found for these filters'],
      ['cve', '/v1/cves', 'No vulnerabilities found for these filters'],
      ['package', '/v1/packages', 'No vulnerable packages found for these filters'],
      ['buildpack', '/v1/buildpacks', 'No buildpacks found for these filters'],
    ] as const;
    const refused = () => {
      throw new HostError(401, 'refused', 'token refused');
    };
    const empty = (harness: RouterTestingHarness) => texts(harness, '[data-test="empty"] span:not([aria-hidden])');
    const failed = (harness: RouterTestingHarness) => texts(harness, '[data-test="empty-error"] > span:not([aria-hidden])');
    const banner = (harness: RouterTestingHarness) => texts(harness, '[data-test="errors"] > div');

    it.each(VIEWS)('by %s says that none was found when every scanner answered', async (view, _path, none) => {
      const harness = await render(`/vulnscan?view=${view}`, new Host(answers(), listed([foundation('a')])));
      expect(empty(harness)).toEqual([none]);
      expect(failed(harness)).toEqual([]);
      expect(one(harness, '[data-test="refresh"]')).toBeNull();
    });

    it.each(VIEWS)('by %s says that it could not be read when no CF answered, and names them', async (view, path) => {
      const harness = await create(new Host(answers({ '/v1/summary': refused, [path]: refused }), listed([foundation('a'), foundation('b')])));
      seedEndpointsDataService(['a', 'b'].map(guid => ({ guid, name: `CF ${guid}` }) as EndpointModel));
      await harness.navigateByUrl(`/vulnscan?view=${view}`);
      await settle(harness);

      expect(empty(harness)).toEqual([]);
      expect(failed(harness)).toEqual(['The vulnerabilities could not be read']);
      expect(banner(harness)).toEqual(['CF a: failed to load', 'CF b: failed to load']);
      expect(one(harness, 'app-signal-list')!.textContent).not.toMatch(/no vulner|no buildpack/i);
    });

    it.each(VIEWS)('by %s says that nobody was asked when the link names only a CF that is not connected', async view => {
      const host = new Host(answers(), listed([foundation('a')]));
      const harness = await render(`/vulnscan?cf=off&view=${view}`, host);

      expect(asked(host)).toEqual([]);
      expect(empty(harness)).toEqual(['No scanner was asked. CF off: not connected, connect it on the Endpoints page']);
      // Nothing failed, so there is nothing to retry either.
      expect(failed(harness)).toEqual([]);
      expect(banner(harness)).toEqual([]);
    });

    it.each(VIEWS)('by %s says whose answer it is when only some CFs answered', async (view, path, none) => {
      const host = new Host(answers({ [`b ${path}`]: refused }), listed([foundation('a'), foundation('b')]));
      const harness = await render(`/vulnscan?view=${view}`, host);
      expect(empty(harness)).toEqual([`${none} in the Cloud Foundry endpoints that could be read`]);
      expect(banner(harness)).toEqual([]);
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['refused: the scanner did not accept your session for CF b, try reconnecting it']);
    });

    it('a partial answer keeps its rows, without the failed state', async () => {
      const host = new Host(
        answers({ 'a /v1/cves': () => ({ cves: [cve('CVE-2026-0001')], scope: 'visible' }), 'b /v1/cves': refused }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await render('/vulnscan?view=cve', host);
      expect(all(harness, '[data-test="row"]')).toHaveLength(1);
      expect(banner(harness)).toEqual([]);
      expect(failed(harness)).toEqual([]);
    });

    it.each(VIEWS)('by %s asks for the list and the totals again with Retry', async (view, path) => {
      let down = true;
      const next = deferred();
      const answer = answers();
      const host = new Host(
        // The questions asked once a visit are answered all along.
        call => (['/v1/access', COVERAGE].includes(pathOf(call)) ? answer(call) : down ? refused() : next.promise.then(() => answer(call))),
        listed([foundation('a')]),
      );
      const harness = await render(`/vulnscan?view=${view}`, host);
      down = false;
      const retry = one(harness, '[data-test="empty-error-retry"]')!;
      retry.focus();
      retry.click();
      await vi.waitFor(() => expect(one(harness, '[data-test="loading"]')).not.toBeNull());

      // Retry goes while the list is read: focus moves to the view's button.
      expect(document.activeElement).toBe(one(harness, `[data-test="view-${view}"]`));
      expect(banner(harness)).toEqual([]);
      next.resolve();
      await settle(harness);

      expect(callsTo(host, path)).toHaveLength(2);
      expect(empty(harness)).toHaveLength(1);
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['0 droplets affected, in 0 apps']);
      expect(all(harness, '[data-test="coverage-alert"]')).toHaveLength(0);
    });
  });

  // The totals and the list are asked for apart, so each can fail alone.
  describe('what the page says of the answers it has', () => {
    const down = () => { throw new HostError(502, 'unreachable', 'down'); };
    const region = (harness: RouterTestingHarness) => texts(harness, '[role="status"]')[0];
    const total = (harness: RouterTestingHarness) => texts(harness, '[data-test="affected-total"]');
    const why = (harness: RouterTestingHarness) => texts(harness, '[data-test="export-why"]');
    const coverage = (harness: RouterTestingHarness) => texts(harness, '[data-test="coverage-alert"]');
    const rows = () => ({ rows: [row('https://api.a.example.com', 1)], next: '', scope: 'visible', total: 1 });
    const NONE = /no scanner|unreachable|no answer/i;

    it('that no scanner answered, when neither the totals nor the list was read', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': down, '/v1/findings': down }), listed([foundation('a')])));
      expect(region(harness)).toBe('No scanner answered');
      expect(total(harness)).toEqual(['Droplets affected: — (no scanner answered)']);
      expect(why(harness)).toEqual(['Nothing to export: no scanner answered']);
      expect(coverage(harness)).toEqual(['CF a: unreachable']);
    });

    it('that the totals could not be read, when only they failed', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': down, '/v1/findings': rows }), listed([foundation('a')])));
      expect(all(harness, '[data-test="row"]')).toHaveLength(1);
      expect(region(harness)).toBe('The totals could not be read');
      expect(total(harness)).toEqual(['Droplets affected: — (the totals could not be read)']);
      expect(why(harness)).toEqual([]);
      expect(coverage(harness)).toEqual(['CF a: its totals could not be read']);
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);

      // Another view is read: what the last one showed of the scanner holds.
      const seen = new Set<string>();
      new MutationObserver(() => seen.add([...coverage(harness), ...total(harness)].join()))
        .observe(harness.routeNativeElement!, { childList: true, characterData: true, subtree: true });
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect([...seen]).toEqual(['CF a: its totals could not be read,Droplets affected: — (the totals could not be read)']);
    });

    it('that the totals could not be read, when the list broke off after its first rows', async () => {
      const A = 'https://api.a.example.com';
      const first = Array.from({ length: 1000 }, (_, i) => row(A, i));
      const broken = pagedFindings({ a: [first, new HostError(502, 'unreachable', 'down'), [row(A, 1000)]] });
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': down, '/v1/findings': broken }), listed([foundation('a')])));
      expect(all(harness, '[data-test="row"]')).toHaveLength(25);
      expect(region(harness)).toBe('The totals could not be read');
      expect(why(harness)).toEqual([]);
      expect(coverage(harness)).toEqual(['CF a: its totals and its list could not be read in full']);
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);
    });

    // An answer that cannot be used is an answer all the same.
    it('that the totals could not be read, when a scanner answered with what cannot be used', async () => {
      const broken = { ...summary(1), by_severity: null };
      const host = new Host(answers({ '/v1/summary': () => broken, '/v1/findings': down }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      expect(region(harness)).toBe('The totals could not be read');
      expect(total(harness)).toEqual(['Droplets affected: — (the totals could not be read)']);
      expect(why(harness)).toEqual([]);
      expect(coverage(harness)).toEqual(['CF a: its totals and its list could not be read in full']);
    });

    it.each([
      ['app', '/v1/findings', { rows: null, next: '', scope: 'visible', total: 0 }],
      // Not a row: no one CF can be blamed for what it does to the list.
      ['app', '/v1/findings', { rows: [null, null], next: '', scope: 'visible', total: 2 }],
      ['cve', '/v1/cves', { cves: [null, null], scope: 'visible' }],
      ['cve', '/v1/cves', null],
      ['package', '/v1/packages', { packages: null, scope: 'visible' }],
    ])('of a CF whose totals failed and whose view by %s cannot be used, not that it is out of reach', async (view, path, broken) => {
      const host = new Host(answers({ '/v1/summary': down, [path]: () => broken }), listed([foundation('a')]));
      const harness = await render(`/vulnscan?view=${view}`, host);
      expect(region(harness)).toBe('The totals could not be read');
      expect(coverage(harness)).toEqual(['CF a: its totals and its list could not be read in full']);
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);
    });

    // Nor is one that refuses what it was asked: it did answer.
    const REFUSALS = [
      [429, 'rate limited', 'The scanner is asked too often, try again shortly'],
      [400, 'droplets must be running or deployable', 'Request not accepted: droplets must be running or deployable'],
      [404, 'not found', 'The answer could not be used'],
      [413, 'request body too large', 'The answer could not be used'],
    ] as const;
    const refuse = (status: number, message: string) => () => { throw new HostError(status, null, message); };

    it.each(REFUSALS.flatMap(refusal => [['app', '/v1/findings', ...refusal], ['cve', '/v1/cves', ...refusal]] as const))(
      'what the view by %s (%s) and the totals failed for when the scanner answers %i', async (view, path, status, message, reason) => {
        const host = new Host(answers({ '/v1/summary': refuse(status, message), [path]: refuse(status, message) }), listed([foundation('a')]));
        host.download = async () => refuse(status, message)();
        const harness = await render(`/vulnscan?view=${view}`, host);
        expect(region(harness)).toBe('The totals could not be read');
        expect(total(harness)).toEqual(['Droplets affected: — (the totals could not be read)']);
        expect(coverage(harness)).toEqual([`CF a: its totals and its list could not be read in full. ${reason}`]);
        expect(why(harness)).toEqual([]);
        expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);

        await click(harness, one(harness, '[data-test="export-csv"]'));
        const line = `No export: CF a: its export could not be read. ${reason}`;
        expect(texts(harness, '[data-test="export-result"]')).toEqual([line]);
        expect(region(harness)).toBe(line);
      });

    it.each([
      ['the totals', 'its totals could not be read', { '/v1/summary': refuse(429, 'rate limited') }],
      ['the list', 'its list could not be read in full', { '/v1/findings': refuse(429, 'rate limited') }],
      ['the totals, and the list is out of reach', 'its totals and its list could not be read in full', { '/v1/summary': refuse(429, 'rate limited'), '/v1/findings': down }],
    ])('that a scanner is asked too often when it says so for %s', async (_name, lacking, over) => {
      const harness = await render('/vulnscan', new Host(answers(over), listed([foundation('a')])));
      expect(coverage(harness)).toEqual([`CF a: ${lacking}. ${REFUSALS[0][2]}`]);
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);
    });

    // The rows read before look like a whole list: only the line says that
    // they are not.
    it.each([
      ...REFUSALS.map(([status, message, reason]) => [status, null, message, reason] as const),
      [401, 'refused', 'no', 'The scanner did not accept your session for CF a, try reconnecting it'],
      [409, 'not_connected', 'no', 'Not connected, connect it on the Endpoints page'],
      [404, 'not_served', 'no', 'No scanner serves it'],
    ] as const)('that a list is not whole, and why, when its second page is answered with %i (%s)', async (status, coverageOf, message, reason) => {
      const A = 'https://api.a.example.com';
      const first = Array.from({ length: 1000 }, (_, i) => row(A, i));
      const broken = () => pagedFindings({ a: [first, new HostError(status, coverageOf, message), [row(A, 1000)]] });
      const line = async (over: Parameters<typeof answers>[0]) => {
        const harness = await render('/vulnscan', new Host(answers({ '/v1/findings': broken(), ...over }), listed([foundation('a')])));
        expect(all(harness, '[data-test="row"]')).toHaveLength(25);
        return coverage(harness);
      };
      expect(await line({})).toEqual([`CF a: its list could not be read in full. ${reason}`]);
      TestBed.resetTestingModule();
      expect(await line({ '/v1/summary': down })).toEqual([`CF a: its totals and its list could not be read in full. ${reason}`]);
    });

    it('that a list is not whole, when the reason given is that of the totals', async () => {
      const A = 'https://api.a.example.com';
      const first = Array.from({ length: 1000 }, (_, i) => row(A, i));
      const broken = pagedFindings({ a: [first, new HostError(502, 'unreachable', 'down'), [row(A, 1000)]] });
      const refused = () => { throw new HostError(401, 'refused', 'no'); };
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': refused, '/v1/findings': broken }), listed([foundation('a')])));
      expect(all(harness, '[data-test="row"]')).toHaveLength(25);
      expect(coverage(harness)).toEqual([
        'CF a: its totals and its list could not be read in full. The scanner did not accept your session for CF a, try reconnecting it',
      ]);
    });

    it('the start of a long message of the scanner, as text', async () => {
      const message = `<b>no</b>\n  ${'word '.repeat(60)}`;
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': refuse(400, message) }), listed([foundation('a')])));
      const [line] = coverage(harness);
      expect(line).toMatch(/^CF a: its totals could not be read\. Request not accepted: <b>no<\/b> word .* word…$/);
      expect(line.length).toBeLessThan(190);
    });

    it('the totals of the others, when those of one CF cannot be used', async () => {
      const broken = { ...summary(1), by_severity: null };
      const host = new Host(answers({ 'a /v1/summary': () => broken, 'b /v1/summary': () => summary(2) }), listed([foundation('a'), foundation('b')]));
      const harness = await render('/vulnscan', host);
      expect(region(harness)).toBe('2 droplets affected, in 2 apps of the Cloud Foundry endpoints that could be read');
      expect(texts(harness, '[data-test="cf-total"]')).toEqual(['CF a: —', 'CF b: 2 droplets affected, in 2 apps']);
      expect(coverage(harness)).toEqual(['CF a: its totals could not be read']);
    });

    it('the totals, when only the list failed', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': () => summary(3), '/v1/findings': down }), listed([foundation('a')])));
      expect(region(harness)).toBe('3 droplets affected, in 3 apps');
      expect(total(harness)).toEqual(['3 droplets affected, in 3 apps']);
      expect(why(harness)).toEqual([]);
      expect(texts(harness, '[data-test="empty-error"] > span:not([aria-hidden])')).toEqual(['The vulnerabilities could not be read']);
      expect(coverage(harness)).toEqual(['CF a: its list could not be read in full']);
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);
    });

    it('of each CF what it did not answer', async () => {
      const host = new Host(
        answers({ 'a /v1/summary': down, 'b /v1/findings': down, 'c /v1/summary': down, 'c /v1/findings': down }),
        listed([foundation('a'), foundation('b'), foundation('c')]),
      );
      expect(coverage(await render('/vulnscan', host)).sort())
        .toEqual(['CF a: its totals could not be read', 'CF b: its list could not be read in full', 'CF c: unreachable']);
    });

    it.each([
      ['refused', 'unreachable', 'refused: the scanner did not accept your session for CF a, try reconnecting it'],
      ['unreachable', 'refused', 'refused: the scanner did not accept your session for CF a, try reconnecting it'],
      ['unreachable', 'not_connected', 'CF a: not connected, connect it on the Endpoints page'],
      ['unreachable', 'not_served', 'CF a: no scanner serves it'],
      ['not_served', 'refused', 'refused: the scanner did not accept your session for CF a, try reconnecting it'],
    ] as const)('the reason to act on, when the totals fail as %s and the list as %s', async (totals, list, line) => {
      const fail = (coverage: Coverage) => () => { throw new HostError(502, coverage, 'no'); };
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': fail(totals), '/v1/findings': fail(list) }), listed([foundation('a')])));
      expect(coverage(harness)).toEqual([line]);
    });

    // Until both have answered, a failure of one stands beside an answer
    // of the load before: together they do not say that nobody answers.
    it.each([
      ['the list failed before, and now the totals do', [true, false], [false, true], 'list', 'CF a: its totals could not be read'],
      ['the totals failed before, and now the list does', [false, true], [true, false], 'totals', 'CF a: its list could not be read in full'],
      ['both failed before, and now the totals cannot be used', [false, false], ['broken', true], 'list', 'CF a: its totals could not be read'],
    ] as const)('never that a CF is out of reach when %s', async (_name, before, after, held, line) => {
      const gate = deferred();
      const second = (call: FakeCall) => (call.body as QueryBody | null)?.severities !== undefined;
      const give = (call: FakeCall, what: 'totals' | 'list', value: unknown) => {
        const how = (second(call) ? after : before)[what === 'totals' ? 0 : 1];
        const answer = () => (how === 'broken' ? null : how ? value : down());
        return second(call) && what === held ? gate.promise.then(answer) : answer();
      };
      const host = new Host(
        answers({ '/v1/summary': call => give(call, 'totals', summary(3)), '/v1/findings': call => give(call, 'list', rows()) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(host.calls.filter(second)).toHaveLength(2));
      await vi.waitFor(() => expect(coverage(harness)).toEqual(['CF a: its totals and its list could not be read in full']));
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);

      gate.resolve();
      await settle(harness);
      expect(coverage(harness)).toEqual([line]);
    });

    it('never that a CF is out of reach beside the first rows it has just given', async () => {
      const A = 'https://api.a.example.com';
      const gates = { summary: deferred(), rest: deferred() };
      const paged = pagedFindings({ a: [Array.from({ length: 1000 }, (_, i) => row(A, i)), [row(A, 1000)]] });
      const again = (call: FakeCall) => (call.body as QueryBody).severities !== undefined;
      const host = new Host(
        answers({
          '/v1/summary': call => (again(call) ? gates.summary.promise.then(down) : down()),
          '/v1/findings': call => (!again(call) ? down() : (call.body as QueryBody).cursor ? gates.rest.promise.then(() => paged(call)) : paged(call)),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(coverage(harness)).toEqual(['CF a: unreachable']);

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(all(harness, '[data-test="row"]')).toHaveLength(25));
      await vi.waitFor(() => expect(one(harness, '[data-test="view-reading"]')).not.toBeNull());
      const now = () => ({ lines: coverage(harness), total: total(harness), why: why(harness) });
      const read = { lines: ['CF a: its totals could not be read'], total: ['Droplets affected: — (the totals could not be read)'], why: [] };
      expect(now()).toEqual(read);
      expect(harness.routeNativeElement!.innerHTML).not.toMatch(NONE);

      gates.summary.resolve();
      gates.rest.resolve();
      await settle(harness);
      expect(now()).toEqual(read);
    });

    it('keeps the export off, and its words, while another view is read and the scanners are down', async () => {
      const next = deferred();
      const host = new Host(
        answers({ '/v1/summary': down, '/v1/findings': down, '/v1/cves': () => next.promise.then(down) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      const seen = new Set<string>();
      const now = () => [...why(harness), ...total(harness), ...coverage(harness), one(harness, '[data-test="export-csv"]')!.getAttribute('aria-disabled')].join('|');
      const before = now();
      expect(before).toContain('Nothing to export: no scanner answered|');
      new MutationObserver(() => seen.add(now()))
        .observe(harness.routeNativeElement!, { attributes: true, childList: true, characterData: true, subtree: true });

      one(harness, '[data-test="view-cve"]')!.click();
      await vi.waitFor(() => expect(callsTo(host, '/v1/cves')).toHaveLength(1));
      await vi.waitFor(() => expect(region(harness)).toBe(''));
      expect(now()).toBe(before);
      next.resolve();
      await settle(harness);
      expect(region(harness)).toBe('No scanner answered');
      expect([...seen]).toEqual([before]);
    });

    it('offers the export again once a list is read, though the totals still fail', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': down, '/v1/findings': down }), listed([foundation('a')])));
      expect(why(harness)).toEqual(['Nothing to export: no scanner answered']);
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(why(harness)).toEqual([]);
      expect(region(harness)).toBe('The totals could not be read');
    });
  });

  // The list has its own Retry, for a list no CF answered.
  describe('totals that could not be read', () => {
    const down = () => { throw new HostError(502, 'unreachable', 'down'); };
    const retry = (harness: RouterTestingHarness) => one(harness, '[data-test="totals-retry"]');
    const total = (harness: RouterTestingHarness) => texts(harness, '[data-test="affected-total"]')[0];
    const region = (harness: RouterTestingHarness) => texts(harness, '[role="status"]')[0];
    const UNREAD = 'Droplets affected: — (the totals could not be read)';

    it('are asked for again with Retry, and the list is not', async () => {
      const asks: ReturnType<typeof deferred>[] = [];
      let working = false;
      const host = new Host(
        answers({
          '/v1/summary': async () => {
            const gate = deferred();
            asks.push(gate);
            await (asks.length === 1 ? undefined : gate.promise);
            return working ? summary(3) : down();
          },
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(total(harness)).toBe(UNREAD);
      const button = retry(harness)!;
      expect(button.textContent!.replace(/\brefresh\b/, '').trim()).toBe('Retry');
      // What it retries: the button of the list has the same name.
      expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent!.trim()).toBe(UNREAD);
      const heard = listen(harness);
      button.focus();
      button.click();

      // It stays, off, until the answer is there, and focus with it.
      await vi.waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
      expect(texts(harness, '[data-test="totals-reading"]')).toEqual(['Updating the totals…']);
      button.click();
      expect(asks).toHaveLength(2);
      asks[1].resolve();
      await settle(harness);
      expect([retry(harness), button.getAttribute('aria-disabled'), document.activeElement]).toEqual([button, null, button]);
      expect(heard).toEqual(['The totals could not be read']);

      working = true;
      button.click();
      await vi.waitFor(() => expect(asks).toHaveLength(3));
      asks[2].resolve();
      await settle(harness);
      expect(total(harness)).toBe('3 droplets affected, in 3 apps');
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual([]);
      expect(heard).toEqual(['The totals could not be read', '3 droplets affected, in 3 apps']);
      // The button went: focus is at the view shown, not lost (WCAG 2.4.3).
      expect(retry(harness)).toBeNull();
      expect(document.activeElement).toBe(one(harness, '[data-test="view-app"]'));
      expect(callsTo(host, '/v1/findings')).toHaveLength(1);
    });

    it('do not move focus that is elsewhere when Retry goes', async () => {
      let working = false;
      const harness = await render('/vulnscan', new Host(answers({ '/v1/summary': () => (working ? summary(3) : down()) }), listed([foundation('a')])));
      working = true;
      const severity = box(harness, 'severity-LOW');
      severity.focus();
      await click(harness, severity);
      expect(retry(harness)).toBeNull();
      expect(document.activeElement).toBe(severity);
    });

    it.each([
      ['every CF answered', '/vulnscan', {}, false],
      ['one of the CFs failed', '/vulnscan', { 'b /v1/summary': down }, true],
      ['one refused', '/vulnscan', { 'b /v1/summary': () => { throw new HostError(401, 'refused', 'no'); } }, true],
      ['one has no scanner', '/vulnscan', { 'b /v1/summary': () => { throw new HostError(404, 'not_served', 'no'); } }, false],
      ['the filters name a CF that cannot be asked', '/vulnscan?cf=a&cf=off', {}, false],
      ['the filters name only such a CF', '/vulnscan?cf=off', {}, false],
    ] as const)('when %s: Retry, and a new question with a new view, only if asking can help', async (_name, url, over, again) => {
      const host = new Host(answers(over), listed([foundation('a'), foundation('b')]));
      const harness = await render(url, host);
      expect(retry(harness) !== null).toBe(again);
      const before = callsTo(host, '/v1/summary').length;
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(callsTo(host, '/v1/summary')).toHaveLength(again ? 2 * before : before);
    });

    it('are asked for once, for the new filters, when a link changes the view and the filters', async () => {
      const host = new Host(answers({ '/v1/summary': down }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      await TestBed.inject(Router).navigateByUrl('/vulnscan?view=cve&severity=HIGH');
      await settle(harness);
      const severities = (path: string) => callsTo(host, path).map(c => (c.body as QueryBody).severities);
      expect(severities('/v1/summary')).toEqual([undefined, ['HIGH']]);
      expect(severities('/v1/cves')).toEqual([['HIGH']]);
      expect(total(harness)).toBe(UNREAD);
    });

    it('are asked for again when the view changes, with a click or with Back', async () => {
      let working = false;
      const host = new Host(answers({ '/v1/summary': () => (working ? summary(3) : down()) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      const heard = listen(harness);
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(callsTo(host, '/v1/summary')).toHaveLength(2);
      expect(total(harness)).toBe(UNREAD);

      // The view shown already reads no list.
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(callsTo(host, '/v1/summary')).toHaveLength(2);

      working = true;
      TestBed.inject(Location).back();
      await vi.waitFor(() => expect(total(harness)).toBe('3 droplets affected, in 3 apps'));
      await settle(harness);
      expect(callsTo(host, '/v1/summary')).toHaveLength(3);
      expect(region(harness)).toBe('3 droplets affected, in 3 apps');
      expect(heard).toEqual(['The totals could not be read', '3 droplets affected, in 3 apps']);

      await click(harness, one(harness, '[data-test="view-package"]'));
      expect(callsTo(host, '/v1/summary')).toHaveLength(3);
    });
  });

  describe('while new filters are read', () => {
    const changed = (call: FakeCall) => (call.body as QueryBody).severities !== undefined;
    const updating = (harness: RouterTestingHarness) => one(harness, '[data-test="view-reading"]') !== null;
    const numbered = (n: number) => Array.from({ length: n }, (_, i) => String(i).padStart(3, '0'));

    const VIEWS = [
      ['cve', '/v1/cves', (n: number) => ({ cves: numbered(n).map(i => cve(`CVE-2026-0${i}`)), scope: 'visible' })],
      ['package', '/v1/packages', (n: number) => ({ packages: numbered(n).map(i => pkg(`lib${i}`, 1)), scope: 'visible' })],
      ['buildpack', '/v1/buildpacks', (n: number) => ({ buildpacks: numbered(n).map(i => buildpack(`bp${i}`)), scope: 'visible' })],
    ] as const;

    it.each(VIEWS)('the view by %s keeps its rows, then goes back to the first page', async (view, path, answer) => {
      const next = deferred();
      const host = new Host(answers({ [path]: call => (changed(call) ? next.promise.then(() => answer(70)) : answer(60)) }), listed([foundation('a')]));
      const harness = await render(`/vulnscan?view=${view}`, host);
      const element = one(harness, `app-vulnscan-by-${view}-view`)!;
      await click(harness, one(harness, 'button[aria-label="Next page"]'));
      const shown = texts(harness, '[data-test="row"]');
      expect(shown).toHaveLength(25);
      expect(updating(harness)).toBe(false);

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      expect(texts(harness, '[data-test="row"]')).toEqual(shown);
      expect(texts(harness, '[data-test="page-range"]')).toEqual(['26 – 50 of 60']);
      expect(element.getAttribute('aria-busy')).toBe('true');

      next.resolve();
      await settle(harness);
      expect(texts(harness, '[data-test="page-range"]')).toEqual(['1 – 25 of 70']);
      expect(updating(harness)).toBe(false);
      expect(element.getAttribute('aria-busy')).toBeNull();
    });

    it.each(VIEWS)('the view by %s drops its rows when the next read fails', async (view, path, answer) => {
      for (const failing of [() => { throw new HostError(502, 'unreachable', 'down'); }, () => ({ [`${view}s`]: [null, null] })]) {
        const host = new Host(answers({ [path]: call => (changed(call) ? failing() : answer(3)) }), listed([foundation('a')]));
        const harness = await render(`/vulnscan?view=${view}`, host);
        expect(all(harness, '[data-test="row"]')).toHaveLength(3);

        await click(harness, box(harness, 'severity-LOW'));
        expect(all(harness, '[data-test="row"]')).toHaveLength(0);
        expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: its list could not be read in full']);
        expect(updating(harness)).toBe(false);
        TestBed.resetTestingModule();
      }
    });

    it('a view opened while another was updating is not marked', async () => {
      const host = new Host(
        answers({ '/v1/packages': call => (changed(call) ? untilAborted(call.signal) : { packages: [pkg('openssl', 1)], scope: 'visible' }) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan?view=package', host);
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(updating(harness)).toBe(true));
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(updating(harness)).toBe(false);
    });

    it('the totals stay, marked, until the next ones are read', async () => {
      const next = deferred();
      const host = new Host(answers({ '/v1/summary': call => (changed(call) ? next.promise.then(() => summary(7)) : summary(3)) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      const mark = () => texts(harness, '[data-test="totals-reading"]');
      expect(mark()).toEqual([]);

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(mark()).toEqual(['Updating the totals…']));
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['3 droplets affected, in 3 apps']);
      expect(one(harness, 'section[aria-label="Totals"]')!.getAttribute('aria-busy')).toBe('true');

      next.resolve();
      await settle(harness);
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['7 droplets affected, in 7 apps']);
      expect(mark()).toEqual([]);
      expect(one(harness, 'section[aria-label="Totals"]')!.getAttribute('aria-busy')).toBeNull();
    });

    it('the totals go when the next read fails', async () => {
      const host = new Host(
        answers({ '/v1/summary': call => { if (changed(call)) { throw new HostError(502, 'unreachable', 'down'); } return summary(3); } }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      await click(harness, box(harness, 'severity-LOW'));
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['Droplets affected: — (the totals could not be read)']);
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: its totals could not be read']);
    });

    it('the totals are neither kept nor said to be read when their answer cannot be used', async () => {
      const host = new Host(
        answers({ '/v1/summary': call => (changed(call) ? { ...summary(1), by_severity: null } : summary(3)) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      await click(harness, box(harness, 'severity-LOW'));
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['Droplets affected: — (the totals could not be read)']);
      expect(texts(harness, '[data-test="totals-reading"]')).toEqual([]);
      expect(texts(harness, '[role="status"]')[0]).toBe('The totals could not be read');
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: its totals could not be read']);
      expect(harness.routeNativeElement!.textContent).not.toContain('could not be asked');
    });

    it('the failure of a list is not shown again once a later read went well', async () => {
      const gate = deferred();
      const down = () => { throw new HostError(502, 'unreachable', 'down'); };
      const reads = [
        down,
        () => ({ rows: [], next: '', scope: 'visible', total: 0 }),
        () => gate.promise.then(() => ({ rows: [], next: '', scope: 'visible', total: 0 })),
      ];
      let n = 0;
      const host = new Host(
        answers({ '/v1/summary': call => (changed(call) || n > 1 ? summary(3) : down()), '/v1/findings': () => reads[n++]() }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      const lines = () => texts(harness, '[data-test="coverage-alert"]');
      expect(lines()).toEqual(['CF a: unreachable']);
      box(harness, 'severity-LOW').click();
      await settle(harness);
      expect(lines()).toEqual([]);

      const seen = new Set<string>();
      new MutationObserver(() => lines().forEach(line => seen.add(line)))
        .observe(harness.routeNativeElement!, { childList: true, characterData: true, subtree: true });
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(n).toBe(3));
      gate.resolve();
      await settle(harness);
      expect([...seen]).toEqual([]);
    });

    it('the failure of a list stays while another view is read', async () => {
      const gate = deferred();
      const host = new Host(
        answers({ '/v1/findings': () => { throw new HostError(502, 'unreachable', 'down'); }, '/v1/cves': () => gate.promise.then(() => ({ cves: [], scope: 'visible' })) }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      const lines = () => texts(harness, '[data-test="coverage-alert"]');
      one(harness, '[data-test="view-cve"]')!.click();
      await vi.waitFor(() => expect(callsTo(host, '/v1/cves')).toHaveLength(1));
      expect(lines()).toEqual(['CF a: its list could not be read in full']);
      gate.resolve();
      await settle(harness);
      expect(lines()).toEqual([]);
    });

    // Nobody was asked then, but a CF is now, and its totals can take long.
    it('"no scanner was asked" goes as soon as a CF is asked', async () => {
      const next = { summary: deferred(), findings: deferred() };
      const host = new Host(
        answers({
          '/v1/summary': () => next.summary.promise.then(() => summary(3)),
          '/v1/findings': () => next.findings.promise.then(() => ({ rows: [row('https://api.a.example.com', 1)], next: '', scope: 'visible', total: 1 })),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan?cf=off', host);
      const page = () => harness.routeNativeElement!.textContent!;
      expect(page()).toMatch(/no scanner was asked/i);

      one(harness, '[data-test="reset-filters"]')!.click();
      await vi.waitFor(() => expect(callsTo(host, '/v1/summary')).toHaveLength(1));
      for (const step of [() => {}, next.findings.resolve]) {
        step();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(page()).not.toMatch(/no scanner was asked/i);
        expect(texts(harness, 'section[aria-label="Totals"]')).toEqual(['Reading the totals…']);
        expect(one(harness, '[data-test="export-csv"]')!.getAttribute('aria-disabled')).toBeNull();
        expect(texts(harness, '[role="status"]')[0]).toBe('');
      }
      expect(all(harness, '[data-test="row"]')).toHaveLength(1);

      next.summary.resolve();
      await settle(harness);
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['3 droplets affected, in 3 apps']);
    });

    it('the totals do not come back from before the filters asked nothing', async () => {
      const next = deferred();
      let asks = 0;
      const host = new Host(answers({ '/v1/summary': () => (asks++ === 0 ? summary(3) : next.promise.then(() => summary(7))) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      await click(harness, box(harness, 'severity-all'));
      box(harness, 'severity-all').click();
      await vi.waitFor(() => expect(asks).toBe(2));
      expect(one(harness, '[data-test="affected-total"]')).toBeNull();
      expect(one(harness, 'section[aria-label="Totals"]')!.textContent).toContain('Reading the totals…');
      next.resolve();
      await settle(harness);
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['7 droplets affected, in 7 apps']);
    });
  });

  describe('the titles of the vulnerabilities', () => {
    const heads = (harness: RouterTestingHarness) => texts(harness, 'thead th app-abbr-text');
    /** The text under a heading, row by row. */
    const under = (harness: RouterTestingHarness, name: string) => {
      const at = heads(harness).indexOf(name);
      return all(harness, '[data-test="row"]').map(tr => valueText(tr.querySelectorAll('td')[at]).replace(/ (Next|Back to) .*/, ''));
    };
    type Titled = { id: string; title?: string; severity?: 'CRITICAL' | 'LOW' };
    const LISTS = {
      cve: (list: Titled[]) => answers({ '/v1/cves': () => ({ cves: list.map(({ id, ...over }) => cve(id, over)), scope: 'visible' }) }),
      app: (list: Titled[]) => answers({
        '/v1/findings': () => ({ rows: list.map(({ id, ...over }, i) => ({ ...row('https://api.a.example.com', i), ...over, vuln_id: id })), next: '', scope: 'visible', total: list.length }),
      }),
    };
    const open = (view: keyof typeof LISTS, list: Titled[]) =>
      render(view === 'app' ? '/vulnscan' : `/vulnscan?view=${view}`, new Host(LISTS[view](list), listed([foundation('a')])));

    describe.each(['cve', 'app'] as const)('by %s', view => {
      it('has a column after Vulnerability when a row has one', async () => {
        const harness = await open(view, [{ id: 'CVE-1', title: 'Heap overflow', severity: 'CRITICAL' }, { id: 'CVE-2', severity: 'LOW' }]);
        const names = heads(harness);
        expect(names[names.indexOf('Vulnerability') + 1]).toBe('Title');
        expect(under(harness, 'Vulnerability')).toEqual(['CVE-1', 'CVE-2']);
        expect(under(harness, 'Title')).toEqual(['Heap overflow', '']);
      });

      it('has no such column when no row has one', async () => {
        const harness = await open(view, [{ id: 'CVE-1' }, { id: 'CVE-2', title: '' }]);
        expect(heads(harness)).toContain('Vulnerability');
        expect(heads(harness)).not.toContain('Title');
      });

      it('keeps it when only rows that are not shown have one', async () => {
        const plain = Array.from({ length: 25 }, (_, i): Titled => ({ id: `CVE-1-${i + 10}`, severity: 'CRITICAL' }));
        const harness = await open(view, [...plain, { id: 'CVE-2', title: 'Heap overflow', severity: 'LOW' }]);
        expect(all(harness, '[data-test="row"]')).toHaveLength(25);
        expect(heads(harness)).toContain('Title');
        expect(under(harness, 'Title').filter(Boolean)).toEqual([]);
      });

      // The scanner filters this list, so the rows themselves change.
      it.each([
        ['has', 'Heap overflow'],
        ['never had', undefined],
      ])('keeps the columns it has when the filters leave no titled row: it %s the title', async (_, title) => {
        const all5 = LISTS[view]([{ id: 'CVE-1', title }]);
        const fewer = LISTS[view]([{ id: 'CVE-2' }]);
        const asked: number[] = [];
        const harness = await render(view === 'app' ? '/vulnscan' : '/vulnscan?view=cve', new Host(call => {
          const severities = (call.body as { severities?: string[] } | undefined)?.severities;
          if (call.path === (view === 'app' ? '/v1/findings' : '/v1/cves')) {
            asked.push(severities?.length ?? SEVERITIES.length);
          }
          return (severities && severities.length < SEVERITIES.length ? fewer : all5)(call);
        }, listed([foundation('a')])));
        const before = heads(harness);
        expect(before.includes('Title')).toBe(!!title);

        await click(harness, box(harness, 'severity-LOW'));

        expect(asked.at(-1)).toBe(SEVERITIES.length - 1);
        expect(under(harness, 'Vulnerability')).toEqual(['CVE-2']);
        expect(heads(harness)).toEqual(before);
      });

      it('shows the whole title, as plain text', async () => {
        const title = `<b>bold</b> ${'a very long title '.repeat(11)}end`;
        const harness = await open(view, [{ id: 'CVE-1', title }]);
        expect(under(harness, 'Title')).toEqual([title]);
        expect(all(harness, 'tbody b')).toHaveLength(0);
        const cell = all(harness, '[data-test="row"] > td')[heads(harness).indexOf('Title')];
        expect(cell.querySelector('.truncate')).toBeNull();
        expect(cell.classList.contains('truncate')).toBe(false);
      });

      it('sorts by the title, rows without one last', async () => {
        const harness = await open(view, [{ id: 'CVE-1' }, { id: 'CVE-2', title: 'b' }, { id: 'CVE-3', title: 'a' }]);
        await click(harness, one(harness, '[data-test="sort-mode-single"]'));
        const header = () => all(harness, 'thead th button').find(b => b.textContent!.includes('Title'))!;
        await click(harness, header());
        expect(under(harness, 'Vulnerability')).toEqual(['CVE-3', 'CVE-2', 'CVE-1']);
        await click(harness, header());
        expect(under(harness, 'Vulnerability')).toEqual(['CVE-2', 'CVE-3', 'CVE-1']);
      });
    });
  });

  describe('sorting', () => {
    const A = 'https://api.a.example.com';
    const B = 'https://api.b.example.com';
    const findings = (...rows: Row[]) => () => ({ rows, next: '', scope: 'visible', total: rows.length });
    const header = (harness: RouterTestingHarness, name: string) =>
      all(harness, 'thead th').find(th => th.textContent!.includes(name))!;
    const sortBy = (harness: RouterTestingHarness, name: string) => click(harness, header(harness, name).querySelector('button'));
    /** The text of one column, by its place, without the copy button and the keyboard choice that ends a row. */
    const column = (harness: RouterTestingHarness, n: number) => all(harness, `[data-test="row"] > td:nth-child(${n})`).map(td => {
      const cell = td.cloneNode(true) as HTMLElement;
      cell.querySelector('app-group-choice')?.remove();
      return valueText(cell);
    });
    const order = (harness: RouterTestingHarness) => texts(harness, '[data-test="sort-order"]')[0];

    // The scanner's order is by the CF's URL, then the app's GUID.
    const mixed = (cf: string) => [
      { ...row(cf, 1), app_name: 'zeta', severity: 'LOW' as const, fixed: '2.11.0, 2.10' },
      { ...row(cf, 2), app_name: 'Alpha', severity: 'CRITICAL' as const },
      { ...row(cf, 3), app_name: 'beta', severity: 'UNKNOWN' as const, fixed: '2.10-rc.1' },
      { ...row(cf, 4), app_name: 'alpha', severity: 'HIGH' as const },
      { ...row(cf, 5), app_name: 'app10', severity: 'NEGLIGIBLE' as const },
      { ...row(cf, 6), app_name: 'app9', severity: 'MEDIUM' as const },
    ];

    it('lists by Cloud Foundry name first, each in the order of its scanner', async () => {
      const first = { ...foundation('a'), name: 'west' };
      const second = { ...foundation('b'), name: 'east' };
      const host = new Host(
        answers({ 'a /v1/findings': findings(...mixed(A)), 'b /v1/findings': findings(...mixed(B).slice(0, 2)) }),
        listed([first, second]),
      );
      const harness = await render('/vulnscan', host);
      expect(order(harness)).toBe('Sorted by Cloud Foundry, ascending');
      expect(column(harness, 3)).toEqual(['east', 'east', ...Array(6).fill('west')]);
      expect(column(harness, 1)).toEqual(['zeta', 'Alpha', 'zeta', 'Alpha', 'beta', 'alpha', 'app10', 'app9']);
    });

    it('sorts every column, severities by rank', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/findings': findings(...mixed(A)) }), listed([foundation('a')])));

      await sortBy(harness, 'Severity');
      expect(column(harness, 5)).toEqual(['UNKNOWN', 'NEGLIGIBLE', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
      await sortBy(harness, 'Severity');
      expect(column(harness, 5)).toEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'NEGLIGIBLE', 'UNKNOWN']);
      expect(header(harness, 'Severity').getAttribute('aria-sort')).toBe('descending');

      await sortBy(harness, 'App');
      expect(column(harness, 1)).toEqual(['Alpha', 'alpha', 'app9', 'app10', 'beta', 'zeta']);

      // By the lowest version, which shows first; those without a fix last either way.
      await sortBy(harness, 'Fixed in');
      expect(column(harness, 7).slice(0, 3)).toEqual(['2.10-rc.1', '2.10, 2.11.0', 'no fix known']);
      await sortBy(harness, 'Fixed in');
      expect(column(harness, 7).slice(0, 3)).toEqual(['2.10, 2.11.0', '2.10-rc.1', 'no fix known']);

      for (const name of ['Org / space', 'Cloud Foundry', 'Vulnerability', 'Package']) {
        expect(header(harness, name).querySelector('button'), name).not.toBeNull();
      }
    });

    it.each([
      ['cve', ['Vulnerability', 'Severity', 'Fix', 'Apps', 'Droplets', 'Orgs', 'Reported by'], 'Sorted by Severity, descending, then Vulnerability, ascending'],
      ['package', ['Package', 'Installed', 'Vulnerabilities', 'By severity', 'Apps', 'Droplets', 'Reported by'], 'Sorted by Package, ascending, then Installed, ascending'],
      ['buildpack', ['Buildpack', 'Version', 'Stack', 'By severity', 'Apps', 'Droplets', 'Reported by'], 'Sorted by Buildpack, ascending, then Version, ascending, then Stack, ascending'],
    ])('the view by %s sorts by every column, and starts in its own order', async (view, headers, sorted) => {
      const host = new Host(
        answers({
          '/v1/cves': () => ({
            cves: [
              cve('CVE-4', { headline: false, severity: 'CRITICAL', engines: ['trivy'] }),
              cve('CVE-3', { severity: 'LOW' }),
              cve('CVE-2', { severity: 'CRITICAL', engines: ['grype', 'trivy'] }),
              cve('CVE-1', { severity: 'LOW' }),
            ],
            scope: 'visible',
          }),
          '/v1/packages': () => ({ packages: [{ ...pkg('b', 1), installed: '2' }, { ...pkg('b', 1), installed: '1' }, pkg('a', 1)], scope: 'visible' }),
          '/v1/buildpacks': () => ({
            buildpacks: [buildpack('b', { version: '2' }), buildpack('b', { stack: 'cflinuxfs5' }), buildpack('b'), buildpack('a')],
            scope: 'visible',
          }),
        }),
        listed([foundation('a')]),
      );
      const harness = await render(`/vulnscan?view=${view}`, host);
      expect(all(harness, 'thead th').map(th => !!th.querySelector('button'))).toEqual(headers.map(() => true));
      expect(order(harness)).toBe(sorted);
      const expected: Record<string, string[]> = {
        cve: ['CVE-2', 'CVE-4', 'CVE-1', 'CVE-3'],
        package: ['a 1.0', 'b 1', 'b 2'],
        buildpack: ['a 1.0 cflinuxfs4', 'b 1.0 cflinuxfs4', 'b 1.0 cflinuxfs5', 'b 2 cflinuxfs4'],
      };
      const cells = { cve: [1], package: [1, 2], buildpack: [1, 2, 3] }[view]!.map(n => column(harness, n));
      expect(cells[0].map((_, i) => cells.map(c => c[i]).join(' '))).toEqual(expected[view]);
    });

    it.each([
      ['app', { 'App': 'Natural', 'Org / space': 'Natural', 'Cloud Foundry': 'Natural', 'Package': 'Natural', 'Fixed in': 'Semver' }],
      ['cve', {}],
      ['package', { Package: 'Natural', Installed: 'Semver' }],
      ['buildpack', { Buildpack: 'Natural', Version: 'Semver', Stack: 'Natural' }],
    ])('the view by %s offers the sorts that suit each column', async (view, sorts) => {
      const host = new Host(answers({
        '/v1/findings': findings(...mixed(A)),
        '/v1/cves': () => ({ cves: [cve('CVE-1')], scope: 'visible' }),
        '/v1/packages': () => ({ packages: [pkg('a', 1)], scope: 'visible' }),
        '/v1/buildpacks': () => ({ buildpacks: [buildpack('a')], scope: 'visible' }),
      }), listed([foundation('a')]));
      const harness = await render(`/vulnscan?view=${view}`, host);
      await click(harness, one(harness, '[data-test="sort-mode-single"]'));
      await click(harness, one(harness, '[data-test="sort-options-toggle"]'));
      const offered: Record<string, string> = {};
      for (const name of texts(harness, 'thead th button')) {
        const header = name.replace(/ ?sort$/, '');
        await sortBy(harness, header);
        const kind = one(harness, '[data-test="sort-kind"]');
        if (kind) {
          offered[header] = kind.textContent!.replace(/^.*: |arrow_drop_down/g, '');
        }
      }
      expect(offered).toEqual(sorts);
    });

    it('applies the sort chosen for a column', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/findings': findings(...mixed(A)) }), listed([foundation('a')])));
      await sortBy(harness, 'App');
      await click(harness, one(harness, '[data-test="sort-options-toggle"]'));
      await click(harness, one(harness, '[data-test="sort-kind"]'));
      await click(harness, one(harness, '[data-test="sort-kind-choice"][value="alphanumeric"]'));
      expect(column(harness, 1)).toEqual(['Alpha', 'alpha', 'app10', 'app9', 'beta', 'zeta']);
    });

    it('names the engines of every row, in one order', async () => {
      const over = { engines: ['trivy', 'grype'] };
      const host = new Host(answers({
        '/v1/findings': findings({ ...row(A, 1), ...over }),
        '/v1/packages': () => ({ packages: [{ ...pkg('a', 1), ...over }], scope: 'visible' }),
        '/v1/buildpacks': () => ({ buildpacks: [buildpack('a', over)], scope: 'visible' }),
      }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      expect(column(harness, 8)).toEqual(['grype, trivy']);
      for (const view of ['package', 'buildpack']) {
        await click(harness, one(harness, `[data-test="view-${view}"]`));
        expect(column(harness, 7), view).toEqual(['grype, trivy']);
      }
    });

    it('sorts Reported by by the engines it shows', async () => {
      const cves = [
        cve('CVE-1', { engines: ['trivy'], headline: false }),
        cve('CVE-2', { engines: ['grype', 'trivy'] }),
        cve('CVE-3', { engines: ['osv'], headline: false }),
        cve('CVE-4', { engines: ['grype'] }),
      ];
      const harness = await render('/vulnscan?view=cve', new Host(answers({ '/v1/cves': () => ({ cves, scope: 'visible' }) }), listed([foundation('a')])));
      // Two columns to begin with, so a header would add a third.
      await click(harness, one(harness, '[data-test="sort-mode-single"]'));
      await sortBy(harness, 'Reported by');
      expect(column(harness, 7)).toEqual(['grype', 'grype, trivy', 'osv', 'trivy']);
    });

    it('sorts counts as numbers, and severity counts worst severity first', async () => {
      const host = new Host(
        answers({
          '/v1/packages': () => ({
            packages: [
              { ...pkg('few', 2), apps: 10, by_severity: { HIGH: 9 } },
              { ...pkg('many', 10), apps: 9, by_severity: { CRITICAL: 2 } },
              { ...pkg('most', 9), apps: 100, by_severity: { CRITICAL: 10 } },
              { ...pkg('low', 1), apps: 1, by_severity: { HIGH: 9, LOW: 1 } },
            ],
            scope: 'visible',
          }),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan?view=package', host);
      await click(harness, one(harness, '[data-test="sort-mode-single"]'));
      await sortBy(harness, 'Apps');
      expect(column(harness, 1)).toEqual(['low', 'many', 'few', 'most']);
      await sortBy(harness, 'Vulnerabilities');
      expect(column(harness, 1)).toEqual(['low', 'few', 'most', 'many']);
      await sortBy(harness, 'By severity');
      await sortBy(harness, 'By severity');
      expect(column(harness, 1)).toEqual(['most', 'many', 'low', 'few']);
    });

    it('goes back to the first page when the sort changes, and keeps rows that look alike apart', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const alike = Array.from({ length: 30 }, (_, i) => ({ ...row(A, 1), severity: i < 15 ? 'LOW' as const : 'HIGH' as const }));
      const harness = await render('/vulnscan', new Host(answers({ '/v1/findings': findings(...alike) }), listed([foundation('a')])));
      await click(harness, one(harness, 'button[aria-label="Next page"]'));
      expect(texts(harness, '[data-test="page-range"]')).toEqual(['26 – 30 of 30']);

      await sortBy(harness, 'Severity');
      await sortBy(harness, 'Severity');
      expect(texts(harness, '[data-test="page-range"]')).toEqual(['1 – 25 of 30']);
      expect(column(harness, 5).filter(x => x === 'HIGH')).toHaveLength(15);
      expect(warn.mock.calls.flat().join(' ')).not.toContain('NG0955');
      warn.mockRestore();
    });

    it('keeps the sort and the page size of each view, and Reset goes back to its first order', async () => {
      const host = () => new Host(answers({ '/v1/findings': findings(...mixed(A)), '/v1/cves': () => ({ cves: [cve('CVE-1')], scope: 'visible' }) }), listed([foundation('a')]));
      let harness = await render('/vulnscan', host());
      await sortBy(harness, 'Severity');
      header(harness, 'App').querySelector('button')!.dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
      await settle(harness);
      const sorted = 'Sorted by Severity, ascending, then App, ascending';
      expect(order(harness)).toBe(sorted);

      await click(harness, box(harness, 'severity-LOW'));
      expect(order(harness)).toBe(sorted);
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(order(harness)).toBe('Sorted by Severity, descending, then Vulnerability, ascending');
      await click(harness, one(harness, '[data-test="view-app"]'));
      expect(order(harness)).toBe(sorted);

      // Also after the app is loaded afresh.
      TestBed.resetTestingModule();
      harness = await render('/vulnscan', host());
      expect(order(harness)).toBe(sorted);

      await click(harness, one(harness, '[data-test="sort-options-toggle"]'));
      await click(harness, one(harness, '[data-test="sort-reset"]'));
      expect(order(harness)).toBe('Sorted by Cloud Foundry, ascending');
      expect(one(harness, '[data-test="sort-mode-single"]')!.getAttribute('aria-pressed')).toBe('true');
    });

    it('sorts the cards as the table', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/findings': findings(...mixed(A)) }), listed([foundation('a')])));
      await sortBy(harness, 'Severity');
      await click(harness, one(harness, '[data-test="view-toggle"]'));
      expect(order(harness)).toBe('Sorted by Severity, ascending');
      expect(texts(harness, '[data-test="card"]')[0]).toContain('UNKNOWN');
      await click(harness, one(harness, '[data-test="sort-options-toggle"]'));
      await click(harness, one(harness, '[data-test="sort-chip-flip"]'));
      expect(texts(harness, '[data-test="card"]')[0]).toContain('CRITICAL');
      await click(harness, one(harness, '[data-test="view-toggle"]'));
      expect(column(harness, 5)[0]).toBe('CRITICAL');
    });

    it.each([
      ['app', []], ['cve', ['apps', 'droplets', 'orgs']], ['package', ['vulns', 'apps', 'droplets']], ['buildpack', ['apps', 'droplets']],
    ])('lines up the counts of the view by %s', async (view, expected) => {
      const harness = await render(`/vulnscan?view=${view}`, new Host(answers({
        '/v1/findings': findings(row(A, 1)), '/v1/cves': () => ({ cves: [cve('CVE-1')], scope: 'visible' }),
        '/v1/packages': () => ({ packages: [pkg('curl', 2)], scope: 'visible' }), '/v1/buildpacks': () => ({ buildpacks: [buildpack('go')], scope: 'visible' }),
      }), listed([foundation('a')])));
      const cells = all(harness, 'tbody tr:first-child td');
      expect(cells.length).toBeGreaterThan(0);
      expect(cells.flatMap((cell, i) => cell.hasAttribute('data-numeric') ? [all(harness, 'thead th')[i].dataset['key']] : [])).toEqual(expected);
    });

    it('keeps the columns and the sort mode of each view', async () => {
      const host = () => new Host(answers({ '/v1/findings': findings(...mixed(A)), '/v1/cves': () => ({ cves: [cve('CVE-1')], scope: 'visible' }) }), listed([foundation('a')]));
      const heads = (harness: RouterTestingHarness) => all(harness, 'thead th').map(th => th.querySelector('app-abbr-text')!.textContent!.trim());
      let harness = await render('/vulnscan', host());
      await click(harness, one(harness, '[data-test="sort-mode-multi"]'));
      await click(harness, one(harness, '[data-test="columns-toggle"]'));
      await click(harness, one(harness, '[data-row="cf"] input'));
      await click(harness, one(harness, 'button[aria-label="Move Severity earlier"]'));
      const changed = ['App', 'Org / space', 'Severity', 'Vulnerability', 'Package', 'Fixed in', 'Reported by'];
      expect(heads(harness)).toEqual(changed);
      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(heads(harness)).toHaveLength(7);

      TestBed.resetTestingModule();
      harness = await render('/vulnscan', host());
      expect(heads(harness)).toEqual(changed);
      expect(one(harness, '[data-test="sort-mode-multi"]')!.getAttribute('aria-pressed')).toBe('true');
    });

    it.each([
      ['a kept sort', { field: 'severity', direction: 'desc' }, 'Sorted by Severity, descending', ['CRITICAL', 'east']],
      ['its first order', undefined, 'Sorted by Cloud Foundry, ascending', ['LOW', 'east']],
    ])('sorts by %s only once every row is read', async (_name, sort, sorted, top) => {
      if (sort) {
        localStorage.setItem('stratos.list-state.v1.vulnscan-by-app', JSON.stringify({ viewMode: 'table', pageSize: [25, 25], pageIndex: [0, 0], sort: [sort, sort] }));
      }
      const second = deferred();
      const lows = (cf: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ ...row(cf, from + i), severity: 'LOW' as const }));
      const paged = pagedFindings({
        a: [[...lows(A, 999), { ...row(A, 999), severity: 'CRITICAL' }], lows(A, 5, 1000)],
        b: [sort ? [{ ...row(B, 1), severity: 'CRITICAL' }, ...lows(B, 2, 2)] : lows(B, 3)],
      });
      const host = new Host(
        answers({ '/v1/findings': call => ((call.body as QueryBody).cursor ? second.promise.then(() => paged(call)) : paged(call)) }),
        listed([{ ...foundation('a'), name: 'west' }, { ...foundation('b'), name: 'east' }]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      await vi.waitFor(() => expect(texts(harness, '[data-test="page-range"]')).toEqual(['1 – 25 of 1008']));
      expect([column(harness, 5)[0], column(harness, 3)[0], column(harness, 1)[0]]).toEqual(['LOW', 'west', 'app 00000']);
      expect(all(harness, 'th button')).toHaveLength(0);
      expect(order(harness)).toBeUndefined();

      second.resolve();
      await settle(harness);
      expect(order(harness)).toBe(sorted);
      // The scanner lists west first; a tie on severity keeps that order.
      expect([column(harness, 5)[0], column(harness, 3)[sort ? 1 : 0]]).toEqual(top);
    });

    it('does not sort the first rows of more than the list size', async () => {
      const many = Array.from({ length: 1000 }, (_, i) => ({ ...row(A, i), severity: i === 999 ? 'CRITICAL' as const : 'LOW' as const }));
      let total = 20_000;
      const host = new Host(
        answers({ '/v1/findings': call => ((call.body as QueryBody).cursor ? { rows: [row(A, 1000)], next: '', scope: 'visible', total } : { rows: many, next: 'p1', scope: 'visible', total }) }),
        listed([foundation('a')]),
      );
      total = 1001;
      const harness = await render('/vulnscan', host);
      await sortBy(harness, 'Severity');
      await sortBy(harness, 'Severity');
      expect(column(harness, 5)[0]).toBe('CRITICAL');

      total = 20_000;
      await click(harness, box(harness, 'severity-LOW'));
      expect(column(harness, 5)[0]).toBe('LOW');
      expect(column(harness, 1)[0]).toBe('app 00000');
      expect(all(harness, 'th button')).toHaveLength(0);
      expect(all(harness, 'th[aria-sort]')).toHaveLength(0);
      expect(one(harness, '[data-test="multi-sort-controls"]')).toBeNull();
      // Its columns and its cards do not need every row.
      expect(all(harness, '[data-test="columns-toggle"], [data-test="view-toggle"]')).toHaveLength(2);

      // The choice comes back with a list that can be sorted.
      total = 1001;
      await click(harness, box(harness, 'severity-LOW'));
      expect(column(harness, 5)[0]).toBe('CRITICAL');
    });
  });

  describe('exports', () => {
    const csv = (harness: RouterTestingHarness) => one(harness, '[data-test="export-csv"]')!;
    const why = (harness: RouterTestingHarness) => texts(harness, '[data-test="export-why"]');
    const result = (harness: RouterTestingHarness) => texts(harness, '[data-test="export-result"]');
    /** The name of the group of buttons. */
    const label = (harness: RouterTestingHarness) =>
      one(harness, `#${one(harness, 'app-vulnscan-export-menu [role="group"]')!.getAttribute('aria-labelledby')}`)!.textContent;
    const isOff = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true';
    const OLD = 'With the earlier filters: ';
    const region = (harness: RouterTestingHarness) => texts(harness, '[role="status"]')[0];

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-14T23:30:00Z'));
    });

    it('saves one file from the two plain buttons when one CF is asked', async () => {
      const host = new Host(answers(), listed([foundation('a'), twin()]));
      const harness = await render('/vulnscan?severity=HIGH', host);
      expect(all(harness, '[data-test="export-cf"]')).toHaveLength(0);
      expect(label(harness)).toBe('Export findings:');
      const json = one(harness, '[data-test="export-ndjson"]')!;
      expect([csv(harness), json].map(b => [b.textContent!.trim(), b.getAttribute('aria-label')])).toEqual([['CSV', null], ['JSON lines', null]]);

      await click(harness, csv(harness));
      expect(host.downloads.map(d => [d.id, d.accept, d.body.severities])).toEqual([['a', 'text/csv', ['HIGH']]]);
      expect(saved.map(s => s.name)).toEqual(['vulnscan-CF-a-2026-12-14.csv']);
      expect(result(harness)).toEqual(['Saved vulnscan-CF-a-2026-12-14.csv']);
      expect(isOff(csv(harness))).toBe(false);
      expect(why(harness)).toEqual([]);

      await click(harness, json);
      expect(host.downloads.at(-1)!.accept).toBe('application/x-ndjson');
      expect(saved.at(-1)!.name).toBe('vulnscan-CF-a-2026-12-14.ndjson');
      expect(result(harness)).toEqual(['Saved vulnscan-CF-a-2026-12-14.ndjson']);
    });

    // Browsers hold back, or ask about, a second download of one click.
    it('gives each CF its own buttons, and saves one file a click', async () => {
      const host = new Host(answers(), listed([foundation('a'), twin(), foundation('b')]));
      const harness = await render('/vulnscan', host);

      expect(exportChoices(harness)).toEqual([['CF a', 'CSV', 'JSON lines'], ['CF b', 'CSV', 'JSON lines']]);
      expect(label(harness)).toBe('Export findings, one file per Cloud Foundry:');
      // The name starts with the text shown (WCAG 2.5.3).
      expect(all(harness, '[data-test="export-cf"] button').map(b => b.getAttribute('aria-label')))
        .toEqual(['CSV, CF a', 'JSON lines, CF a', 'CSV, CF b', 'JSON lines, CF b']);

      await click(harness, all(harness, '[data-test="export-csv"]')[1]);
      expect(host.downloads.map(d => d.id)).toEqual(['b']);
      expect(saved.map(s => s.name)).toEqual(['vulnscan-CF-b-2026-12-14.csv']);
    });

    it.each([['export-csv', 'csv'], ['export-ndjson', 'ndjson']])('saves a file of %s that was cut short as incomplete, and says so', async (button, ending) => {
      const host = new Host(answers(), listed([foundation('a')]));
      host.download = async (_id, _body, accept) => exported(accept, false);
      const harness = await render('/vulnscan', host);

      await click(harness, one(harness, `[data-test="${button}"]`));
      expect(saved.map(s => s.name)).toEqual([`vulnscan-CF-a-2026-12-14-incomplete.${ending}`]);
      expect(result(harness)).toEqual([
        `Saved vulnscan-CF-a-2026-12-14-incomplete.${ending}. It is incomplete: the export broke off before its end.`,
      ]);
    });

    it('names the CF of a failed export, until the filters change', async () => {
      const host = new Host(answers(), listed([foundation('a'), foundation('b')]));
      host.download = async () => { throw new HostError(401, 'refused', 'token refused'); };
      const harness = await render('/vulnscan', host);

      await click(harness, all(harness, '[data-test="export-csv"]')[1]);
      expect(saved).toEqual([]);
      expect(result(harness)).toEqual(['No export: refused: the scanner did not accept your session for CF b, try reconnecting it']);

      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(result(harness)).toHaveLength(1);
      await click(harness, box(harness, 'severity-LOW'));
      expect(result(harness)).toEqual([]);
    });

    it('runs one export at a time, and says why the buttons are off meanwhile', async () => {
      const host = new Host(answers(), listed([foundation('a'), foundation('b')]));
      const asks: ((file: Blob) => void)[] = [];
      host.download = () => new Promise(resolve => asks.push(resolve));
      const harness = await render('/vulnscan', host);
      const buttons = all(harness, '[data-test="export-cf"] button');

      buttons[0].focus();
      buttons[0].click();
      await vi.waitFor(() => expect(why(harness)).toEqual(['Exporting CF a as CSV…']));
      expect(region(harness)).toBe('Exporting CF a as CSV…');
      expect(buttons.every(isOff)).toBe(true);
      // The reason belongs to the buttons it is about, and focus stays.
      const reason = one(harness, '[data-test="export-why"]')!;
      expect(buttons.map(b => b.getAttribute('aria-describedby'))).toEqual(buttons.map(() => reason.id));
      expect(document.activeElement).toBe(buttons[0]);
      buttons[2].click();
      expect(asks).toHaveLength(1);

      asks[0](exported('text/csv'));
      await settle(harness);
      expect(buttons.some(isOff)).toBe(false);
      expect(buttons.map(b => b.getAttribute('aria-describedby'))).toEqual(buttons.map(() => null));
      expect(why(harness)).toEqual([]);
    });

    it.each([
      ['saved', () => exported('text/csv'), 'Saved vulnscan-CF-a-2026-12-14.csv'],
      ['incomplete', () => exported('text/csv', false),
        'Saved vulnscan-CF-a-2026-12-14-incomplete.csv. It is incomplete: the export broke off before its end.'],
      ['failed', () => new HostError(502, 'unreachable', 'down'), 'No export: CF a: its export could not be read'],
      ['not to be read', () => new HostError(200, null, 'no file'), 'No export: CF a: its export could not be read'],
    ])('an export goes on when the filters change, and says whose it is (%s)', async (_how, outcome, line) => {
      const host = new Host(answers(), listed([foundation('a')]));
      let finish = (_outcome: Blob | Error) => {};
      let aborted = false;
      host.download = (_id, body, accept, signal?: AbortSignal) => {
        host.downloads.push({ id: 'a', body, accept });
        signal?.addEventListener('abort', () => (aborted = true));
        return new Promise((resolve, reject) => (finish = o => (o instanceof Error ? reject(o) : resolve(o))));
      };
      const harness = await render('/vulnscan', host);
      csv(harness).click();
      await vi.waitFor(() => expect(why(harness)).toEqual(['Exporting CF a as CSV…']));

      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(why(harness)).toEqual([`${OLD}Exporting CF a as CSV…`]));
      expect(isOff(csv(harness))).toBe(true);

      finish(outcome());
      await settle(harness);
      expect(aborted).toBe(false);
      expect(host.downloads.map(d => d.body.severities)).toEqual([undefined]);
      expect(saved).toHaveLength(line.startsWith('Saved') ? 1 : 0);
      expect(result(harness)).toEqual([`${OLD}${line}`]);
      // The page's one status region says it, and nothing else does.
      expect(region(harness)).toBe(`${OLD}${line}`);
      expect(one(harness, 'app-vulnscan-export-menu')!.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();

      // The next export is of the filters shown, and its line says no more.
      csv(harness).click();
      await vi.waitFor(() => expect(result(harness)).toEqual([]));
      expect(host.downloads).toHaveLength(2);
      finish(exported('text/csv'));
      await settle(harness);
      expect(result(harness)).toEqual(['Saved vulnscan-CF-a-2026-12-14.csv']);
    });

    // No droplet kind is a choice the filters of the URL do not hold.
    it('says that an export is of the earlier filters once no group of droplets is checked', async () => {
      const host = new Host(answers(), listed([foundation('a')]));
      let finish = (_file: Blob) => {};
      host.download = () => new Promise(resolve => (finish = resolve));
      const harness = await render('/vulnscan', host);
      const saved = 'Saved vulnscan-CF-a-2026-12-14.csv';
      csv(harness).click();
      await vi.waitFor(() => expect(why(harness)).toEqual(['Exporting CF a as CSV…']));

      box(harness, 'droplets-running').click();
      await vi.waitFor(() => expect(why(harness)).toEqual([`${OLD}Exporting CF a as CSV…`]));
      finish(exported('text/csv'));
      await settle(harness);
      expect(result(harness)).toEqual([`${OLD}${saved}`]);
      expect(region(harness)).toContain(`${OLD}${saved}`);
      expect(why(harness)).toEqual(['Nothing to export with these filters']);

      // A finished one goes, as with any change of the filters.
      await click(harness, box(harness, 'droplets-running'));
      expect(result(harness)).toEqual([]);
      csv(harness).click();
      await vi.waitFor(() => expect(why(harness)).toEqual(['Exporting CF a as CSV…']));
      finish(exported('text/csv'));
      await settle(harness);
      expect(result(harness)).toEqual([saved]);
      await click(harness, box(harness, 'droplets-running'));
      expect(result(harness)).toEqual([]);
    });

    it('has nothing to export while no scanner answered, until one does', async () => {
      let down = true;
      const answer = answers();
      const host = new Host(call => {
        if (down && !call.path.startsWith('/v1/access')) {
          throw new HostError(502, 'unreachable', 'down');
        }
        return answer(call);
      }, listed([foundation('a'), foundation('b')]));
      const harness = await render('/vulnscan', host);

      expect(all(harness, '[data-test="export-csv"]').map(isOff)).toEqual([true, true]);
      expect(why(harness)).toEqual(['Nothing to export: no scanner answered']);
      await click(harness, csv(harness));
      expect(host.downloads).toEqual([]);

      down = false;
      await click(harness, one(harness, '[data-test="empty-error-retry"]'));
      expect(all(harness, '[data-test="export-csv"]').map(isOff)).toEqual([false, false]);
      expect(why(harness)).toEqual([]);
    });

    it('can export while one of the CFs answers', async () => {
      const failing = () => { throw new HostError(502, 'unreachable', 'down'); };
      const host = new Host(answers({ 'b /v1/summary': failing, 'b /v1/findings': failing }), listed([foundation('a'), foundation('b')]));
      const harness = await render('/vulnscan', host);
      expect(all(harness, '[data-test="export-csv"]').map(isOff)).toEqual([false, false]);
    });

    // An answer the totals cannot use is an answer all the same.
    it('can export rows that are listed, whatever became of the totals', async () => {
      const host = new Host(
        answers({
          '/v1/summary': () => { throw new HostError(502, 'unreachable', 'down'); },
          '/v1/findings': () => ({ rows: [row('https://api.a.example.com', 1)], next: '', scope: 'visible', total: 1 }),
        }),
        listed([foundation('a')]),
      );
      expect(isOff(csv(await render('/vulnscan', host)))).toBe(false);
    });

    it('says why there is nothing to export when the filters choose nothing', async () => {
      const harness = await render('/vulnscan?severity=none', new Host(answers(), listed([foundation('a'), foundation('b')])));
      // The same buttons as with a severity chosen.
      expect(all(harness, '[data-test="export-cf"] button').map(isOff)).toEqual([true, true, true, true]);
      expect(why(harness)).toEqual(['Nothing to export with these filters']);
    });
  });

  describe('statistics', () => {
    const card = (harness: RouterTestingHarness, id: string) => {
      const at = `[data-test="card"][data-card="${id}"]`;
      const without = (el: HTMLElement, left: string) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelectorAll(left).forEach(e => e.remove());
        return copy.textContent!.replace(/\s+/g, ' ').trim();
      };
      return {
        /** Each line without the org and space of an app. */
        lines: all(harness, `${at} li`).map(li => without(li, 'a [data-test="place"]')),
        /** What is seen, and what a screen reader gets. */
        seen: (part: string) => all(harness, `${at} ${part}`).map(e => without(e, '.sr-only')),
        spoken: (part: string) => all(harness, `${at} ${part}`).map(e => without(e, '[aria-hidden="true"]')),
        notes: texts(harness, `${at} [data-test="card-note"]`),
        button: (test: string) => one(harness, `${at} [data-test="${test}"]`),
      };
    };
    const ids = (harness: RouterTestingHarness) => all(harness, '[data-test="card"]').map(c => c.dataset['card']);
    const findings = (n: number): Answer => {
      const rows = [...Array(n).keys()].map(i => row('a', i));
      const pages = [...Array(Math.ceil(n / 1000)).keys()].map(i => rows.slice(1000 * i, 1000 * (i + 1)));
      return pagedFindings({ a: pages, b: [[]] });
    };

    it('is a switch in the URL, which the filters and the views keep', async () => {
      const host = new Host(answers({ '/v1/summary': () => summary(3), '/v1/findings': findings(3), '/v1/cves': () => ({ cves: [cve('CVE-2026-1')], scope: 'visible' }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?severity=HIGH', host);
      expect(callsTo(host, '/v1/apps')).toHaveLength(0);
      expect(ids(harness)).toEqual([]);

      await click(harness, one(harness, '[data-test="show-statistics"]'));
      expect(query().toString()).toBe('severity=HIGH&show=statistics');
      expect(ids(harness)).toEqual(['top-apps', 'top-orgs', 'all', 'place', 'cf', 'vuln', 'severity', 'package', 'fixed', 'engines']);
      expect(all(harness, '[data-test="row"]')).toHaveLength(0);

      await click(harness, one(harness, '[data-test="view-cve"]'));
      expect(query().get('show')).toBe('statistics');
      expect(ids(harness)).toEqual(['top-apps', 'top-orgs', 'all', 'vuln', 'severity', 'fix', 'apps', 'droplets', 'orgs', 'engines']);

      await click(harness, box(harness, 'severity-LOW'));
      expect(query().getAll('severity')).toEqual(['HIGH', 'LOW']);
      expect(query().get('show')).toBe('statistics');

      await click(harness, one(harness, '[data-test="show-table"]'));
      expect(query().has('show')).toBe(false);
      expect(ids(harness)).toEqual([]);
      expect(all(harness, '[data-test="row"]')).toHaveLength(1);
    });

    it('asks for the counts per app once for the filters, whatever is shown meanwhile', async () => {
      const host = new Host(answers({ '/v1/summary': () => summary(1), '/v1/findings': findings(1) }), listed([foundation('a'), foundation('b')]));
      const harness = await render('/vulnscan?show=statistics', host);
      expect(callsTo(host, '/v1/apps').map(c => c.id)).toEqual(['a', 'b']);
      for (const test of ['show-table', 'show-statistics', 'view-app']) {
        await click(harness, one(harness, `[data-test="${test}"]`));
      }
      expect(callsTo(host, '/v1/apps')).toHaveLength(2);
      await click(harness, box(harness, 'severity-LOW'));
      expect(callsTo(host, '/v1/apps')).toHaveLength(4);
    });

    it('does not show the apps of earlier filters when it is opened again', async () => {
      const second = deferred();
      let n = 0;
      const apps = async () => {
        if (n++ > 0) {
          await second.promise;
        }
        return { apps: [appCounts(`app ${n}`, { HIGH: 1 })], scope: 'visible' };
      };
      const host = new Host(answers({ '/v1/summary': () => summary(1), '/v1/findings': findings(1), '/v1/apps': apps }), listed([foundation('a')]));
      const harness = await render('/vulnscan?show=statistics', host);
      expect(card(harness, 'top-apps').lines).toEqual(['app 1 0 critical, 1 high']);
      await click(harness, one(harness, '[data-test="show-table"]'));
      await click(harness, box(harness, 'severity-LOW'));
      one(harness, '[data-test="show-statistics"]')!.click();
      await vi.waitFor(() => expect(card(harness, 'top-apps').notes).toEqual(['Counting…']));
      expect(card(harness, 'top-apps').lines).toEqual([]);
      const heard = listen(harness);
      second.resolve();
      await vi.waitFor(() => expect(card(harness, 'top-apps').lines).toEqual(['app 2 0 critical, 1 high']));
      await settle(harness);
      expect(heard).toEqual(['1 droplet affected, in 1 app']);
    });

    it('says that it counts again while it shows the last numbers', async () => {
      const second = deferred();
      let n = 0;
      const apps = async () => {
        if (n++ > 0) {
          await second.promise;
        }
        return { apps: [appCounts('web', { HIGH: n })], scope: 'visible' };
      };
      const host = new Host(answers({ '/v1/summary': () => summary(1), '/v1/findings': findings(1), '/v1/apps': apps }), listed([foundation('a')]));
      const harness = await render('/vulnscan?show=statistics', host);
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(texts(harness, '[data-test="view-reading"]')).toEqual(['Updating the counts…']));
      expect(card(harness, 'top-apps').lines).toEqual(['web 0 critical, 1 high']);
      second.resolve();
      await vi.waitFor(() => expect(texts(harness, '[data-test="view-reading"]')).toEqual([]));
      expect(card(harness, 'top-apps').lines).toEqual(['web 0 critical, 2 high']);
    });

    it('links the apps, and opens a card for all of its lines', async () => {
      const apps = [...Array(7).keys()].map(i => appCounts(`app ${i}`, { HIGH: 9 - i }));
      const host = new Host(answers({ '/v1/summary': () => summary(7), '/v1/findings': findings(7), '/v1/apps': () => ({ apps, scope: 'visible' }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?show=statistics', host);
      expect(card(harness, 'top-apps').lines).toHaveLength(6);
      expect(card(harness, 'top-apps').lines[0]).toBe('app 0 0 critical, 9 high');
      expect(one(harness, '[data-card="top-apps"] a')!.getAttribute('href')).toBe('/fake/a/apps/g-app%200');
      expect(all(harness, '[data-card="top-apps"] [tabindex="0"]')).toHaveLength(0);

      const button = () => card(harness, 'top-apps').button('card-all')!;
      expect([button().textContent!.trim(), button().getAttribute('aria-expanded')]).toEqual(['Show all 7', 'false']);
      button().focus();
      await click(harness, button());
      expect(card(harness, 'top-apps').lines.at(-1)).toBe('app 6 0 critical, 3 high');
      expect([button().textContent!.trim(), button().getAttribute('aria-expanded')]).toEqual(['Show less', 'true']);
      expect(document.activeElement).toBe(button());
      // It scrolls within, so the keyboard needs to reach it.
      expect(one(harness, '[data-card="top-apps"] [tabindex="0"]')!.getAttribute('aria-label')).toBe('Apps with the most critical');
      await click(harness, button());
      expect(card(harness, 'top-apps').lines).toHaveLength(6);
    });

    it('shows an app with its org / space, and says org and space', async () => {
      const apps = [appCounts('web', { HIGH: 1 }, { org_name: 'shop', space_name: 'prod' }), appCounts('web', { HIGH: 1 }, { app_guid: 'g2', org_name: 'shop', space_name: 'test' })];
      const rows = [{ ...row('a', 0), org_name: 'shop', space_name: 'prod' }];
      const host = new Host(answers({ '/v1/summary': () => summary(2), '/v1/findings': pagedFindings({ a: [rows] }), '/v1/apps': () => ({ apps, scope: 'visible' }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?show=statistics', host);
      const [top, place] = [card(harness, 'top-apps'), card(harness, 'place')];
      expect(top.seen('a')).toEqual(['web shop / prod', 'web shop / test']);
      // Within the link: a list of the links alone tells the two apart.
      expect(top.spoken('a')).toEqual(['web org shop, space prod', 'web org shop, space test']);
      expect([place.seen('h3'), place.spoken('h3')]).toEqual([['Org / space'], ['Org and space']]);
      expect(place.seen('li')[0]).toMatch(/^shop \/ prod /);
      expect(place.spoken('li')[0]).toMatch(/^org shop, space prod /);
    });

    it('orders the vulnerabilities by the newest or the most', async () => {
      const cves = [cve('CVE-2026-1'), cve('CVE-2025-1', { droplets: 9 })];
      const host = new Host(answers({ '/v1/summary': () => summary(2), '/v1/cves': () => ({ cves, scope: 'visible' }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?view=cve&show=statistics', host);
      expect(card(harness, 'vuln').lines).toEqual(['CVE-2026-1 1', 'CVE-2025-1 9']);
      await click(harness, card(harness, 'vuln').button('order-most'));
      expect(card(harness, 'vuln').lines).toEqual(['CVE-2025-1 9', 'CVE-2026-1 1']);
      expect(card(harness, 'vuln').button('order-most')!.getAttribute('aria-pressed')).toBe('true');
      expect(card(harness, 'severity').button('order-most')).toBeNull();
    });

    it('above the limit asks for the packages, and counts the rest once all is loaded', async () => {
      session = { listMaxSize: 1500, listAllowLoadMaxed: true };
      const packages = [pkg('p', 4)];
      const host = new Host(answers({ '/v1/summary': () => summary(2000), '/v1/findings': findings(2000), '/v1/packages': () => ({ packages, scope: 'visible' }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      expect(callsTo(host, '/v1/packages')).toHaveLength(0);
      await click(harness, one(harness, '[data-test="show-statistics"]'));
      expect(callsTo(host, '/v1/packages')).toHaveLength(1);
      // Hiding another column is no reason to ask again.
      await click(harness, one(harness, '[data-test="columns-toggle"]'));
      await click(harness, one(harness, '[data-row="cf"] [data-test="column-show"]'));
      expect(ids(harness)).not.toContain('cf');
      expect(callsTo(host, '/v1/packages')).toHaveLength(1);
      expect(card(harness, 'package').lines).toEqual(['p 1.0 4']);
      expect(card(harness, 'vuln')).toMatchObject({ lines: [], notes: ['Too many findings to count here. Narrow the filters to see this.'] });

      await click(harness, one(harness, '[data-test="load-all"]'));
      expect(card(harness, 'package').lines).toEqual(['pkg 1.0 2000']);
      expect(card(harness, 'vuln').notes).toEqual(['2000 different; findings for each']);
    });

    it('says which scanner is too old, in the cards alone', async () => {
      const host = new Host(answers({ '/v1/summary': () => summary(1), '/v1/findings': findings(1), '/v1/apps': () => { throw new HostError(404, null, 'not found'); } }), listed([foundation('a')]));
      const harness = await render('/vulnscan?show=statistics', host);
      expect(card(harness, 'top-orgs').notes).toEqual(['The scanner of CF a is too old to count apps. Update it to see them.']);
      expect(all(harness, '[data-test="coverage-alert"]')).toHaveLength(0);
    });

    it('asks again for apps that could not be counted when it is opened again', async () => {
      let down = true;
      const apps = () => {
        if (down) {
          throw new HostError(502, 'unreachable', 'down');
        }
        return { apps: [appCounts('web', { CRITICAL: 1 })], scope: 'visible' };
      };
      const host = new Host(answers({ '/v1/summary': () => summary(1), '/v1/findings': findings(1), '/v1/apps': apps }), listed([foundation('a')]));
      const harness = await render('/vulnscan?show=statistics', host);
      expect(card(harness, 'top-apps').notes).toEqual(['The apps could not be counted']);
      const line = 'CF a: its apps could not be counted';
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual([line]);
      expect(texts(harness, '[role="alert"] p')).toEqual([line]);
      down = false;
      await click(harness, one(harness, '[data-test="show-table"]'));
      expect(texts(harness, '[data-test="coverage-alert"]')).toEqual([]);
      await click(harness, one(harness, '[data-test="show-statistics"]'));
      expect(card(harness, 'top-apps').lines).toEqual(['web 1 critical']);
    });

    it('has one line and no cards when nothing is found', async () => {
      const host = new Host(answers({ '/v1/buildpacks': () => ({ buildpacks: [buildpack('go', { by_severity: {} })], scope: 'visible' }) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?view=buildpack&show=statistics', host);
      expect(ids(harness)).toEqual([]);
      expect(texts(harness, '[data-test="nothing-found"]')).toEqual(['No vulnerabilities found for these filters']);
    });

    it('explains its numbers with those of the view', async () => {
      const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')])));
      await click(harness, one(harness, '[data-test="about-counts"]'));
      const lines = () => texts(harness, '[data-test="count-line"] p').length;
      const before = lines();
      await click(harness, one(harness, '[data-test="show-statistics"]'));
      await click(harness, one(harness, '[data-test="about-counts"]'));
      if (!one(harness, '[data-test="count-line"]')) {
        await click(harness, one(harness, '[data-test="about-counts"]'));
      }
      expect(lines()).toBe(before + 1);
    });
  });

  it('no visible apps shows the empty message', async () => {
    const host = new Host(answers({ '/v1/access': () => access('none') }), listed([foundation('a'), foundation('b')]));
    const harness = await render('/vulnscan', host);

    expect(texts(harness, '[data-test="none-visible"]')).toEqual(['No apps are visible to you']);
    expect(callsTo(host, '/v1/summary')).toHaveLength(0);
    expect(callsTo(host, COVERAGE)).toHaveLength(0);
  });

  it('unserved count line', async () => {
    const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')], 2)));
    expect(texts(harness, '[data-test="unserved"]')).toEqual(['2 connected Cloud Foundry endpoints have no scanner']);
  });

  it('shows no unserved line when every connected CF has a scanner', async () => {
    const harness = await render('/vulnscan', new Host(answers(), listed([foundation('a')], 0)));
    expect(one(harness, '[data-test="unserved"]')).toBeNull();
  });

  // Twin endpoints of one CF: the fields use the id the core keeps
  // (uniqueFoundations), so a tag never lands on a dropped twin.
  it('never offers a twin endpoint', async () => {
    const host = new Host(answers(), listed([foundation('a'), twin(), foundation('b')]));
    const harness = await render('/vulnscan', host);
    const values = (name: string) => (all(harness, `[data-test="${name}-box"]`) as HTMLInputElement[]).map(b => b.value);
    await openField(harness, 'cf');
    expect(values('cf')).toEqual(['a', 'b']);
    await openField(harness, 'org');
    expect(values('org')).toEqual(['a:o1', 'a:o2', 'b:o1', 'b:o2']);

    // Unchecked, neither of its endpoints is asked.
    await flip(harness, 'cf', 'a');
    expect(callsTo(host, '/v1/summary').slice(2).map(c => c.id)).toEqual(['b']);
  });

  it('shows a link to a twin endpoint as the CF the core keeps', async () => {
    const host = new Host(answers(), listed([foundation('a'), twin(), foundation('b')]));
    const harness = await render('/vulnscan?cf=a2&org=a2:o1', host);

    expect(fieldTexts(harness)).toEqual(['CF a', 'Org one of a', 'All spaces', 'All apps']);
    expect(callsTo(host, '/v1/summary').map(c => [c.id, (c.body as QueryBody).selectors])).toEqual([['a', [{ org: 'o1' }]]]);
  });

  it('asks the lists once per CF', async () => {
    const host = new Host(answers(), listed([foundation('a'), twin(), foundation('b')]));
    await render('/vulnscan?view=package', host);
    expect(callsTo(host, '/v1/packages').map(c => c.id)).toEqual(['a', 'b']);
  });

  it('discards an aborted load rather than showing it as unreachable', async () => {
    const signals: AbortSignal[] = [];
    const host = new Host(
      answers({
        '/v1/summary': call => {
          if ((call.body as QueryBody).severities) {
            return summary(5);
          }
          signals.push(call.signal);
          return untilAborted(call.signal);
        },
      }),
      listed([foundation('a')]),
    );
    const harness = await create(host);
    // The first load never settles on its own; the filter change aborts it.
    void harness.navigateByUrl('/vulnscan');
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    await harness.navigateByUrl('/vulnscan?severity=HIGH');
    await settle(harness);

    expect(signals[0].aborted).toBe(true);
    expect(harness.routeNativeElement!.textContent).not.toContain('unreachable');
    expect(all(harness, '[data-test="coverage-alert"]')).toHaveLength(0);
    expect(texts(harness, '[data-test="affected-total"]')[0]).toContain('5 droplets affected, in 5 apps');
  });

  it('the by-package view counts vulnerabilities as at least N', async () => {
    const host = new Host(
      answers({
        'a /v1/packages': () => ({ packages: [pkg('openssl', 3)], scope: 'visible' }),
        'b /v1/packages': () => ({ packages: [pkg('openssl', 2)], scope: 'visible' }),
      }),
      listed([foundation('a'), foundation('b')]),
    );
    const harness = await render('/vulnscan?view=package', host);

    const rows = texts(harness, '[data-test="row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('openssl');
    expect(rows[0]).toContain('at least 3');
  });

  it('the by-CVE view merges the CFs', async () => {
    const host = new Host(
      answers({
        'a /v1/cves': () => ({ cves: [cve('CVE-2026-0001', { apps: 2, droplets: 10 })], scope: 'visible' }),
        'b /v1/cves': () => ({ cves: [cve('CVE-2026-0001', { apps: 3, droplets: 20 })], scope: 'visible' }),
      }),
      listed([foundation('a'), foundation('b')]),
    );
    const harness = await render('/vulnscan?view=cve', host);

    expect(all(harness, '[data-test="row"]')).toHaveLength(1);
    const headers = texts(harness, 'thead th');
    const cells = all(harness, '[data-test="row"] td').map(valueText);
    const cell = (name: string) => cells[headers.findIndex(h => h.startsWith(name))];
    expect([cell('Vulnerability'), cell('Apps'), cell('Droplets')]).toEqual(['CVE-2026-0001', '5', '30']);
  });

  // A scanner of another version can leave a list out.
  it.each([
    ['app', '/v1/findings', { rows: null, next: '', scope: 'visible', total: 0 }, { rows: [row('https://api.b.example.com', 1)], next: '', scope: 'visible', total: 1 }],
    ['cve', '/v1/cves', { cves: null, scope: 'visible' }, { cves: [cve('CVE-2026-0001')], scope: 'visible' }],
    ['package', '/v1/packages', { scope: 'visible' }, { packages: [pkg('openssl', 1)], scope: 'visible' }],
    ['buildpack', '/v1/buildpacks', { buildpacks: null, scope: 'visible' }, { buildpacks: [buildpack('go')], scope: 'visible' }],
  ])('names a CF whose answer for the view by %s has no list, and lists the others', async (view, path, broken, sound) => {
    const host = new Host(answers({ [`a ${path}`]: () => broken, [`b ${path}`]: () => sound }), listed([foundation('a'), foundation('b')]));
    const harness = await render(`/vulnscan?view=${view}`, host);

    expect(texts(harness, '[data-test="coverage-alert"]')).toEqual(['CF a: its list could not be read in full']);
    expect(all(harness, '[data-test="row"]')).toHaveLength(1);
  });

  // What stands above the list takes all of a small window, or of one
  // zoomed in: the list keeps room for its rows and the page scrolls.
  it.each(['app', 'cve', 'package', 'buildpack'])('the view by %s has a smallest height', async view => {
    const harness = await render(`/vulnscan?view=${view}`, new Host(answers(), listed([foundation('a')])));
    const classes = one(harness, `app-vulnscan-by-${view}-view`)!.classList;
    expect([classes.contains('min-h-96'), classes.contains('min-h-0')]).toEqual([true, false]);
  });

  // The colours of Stratos's other switches: the chosen one stands out.
  it('marks the view shown by more than a shade', async () => {
    const harness = await render('/vulnscan?view=cve', new Host(answers(), listed([foundation('a')])));
    const marked = () => all(harness, '[data-test^="view-"][aria-pressed]')
      .map(b => [b.dataset['test'], b.getAttribute('aria-pressed'), b.classList.contains('bg-primary'), b.classList.contains('text-on-primary')]);
    const off = (view: string) => [`view-${view}`, 'false', false, false];
    expect(marked()).toEqual([off('app'), ['view-cve', 'true', true, true], off('package'), off('buildpack')]);
    await click(harness, one(harness, '[data-test="view-package"]'));
    expect(marked()).toEqual([off('app'), off('cve'), ['view-package', 'true', true, true], off('buildpack')]);
  });

  it('switching the view keeps the filters', async () => {
    const host = new Host(answers(), listed([foundation('a')]));
    const harness = await render('/vulnscan?severity=HIGH', host);

    await click(harness, one(harness, '[data-test="view-buildpack"]'));
    expect(query().get('view')).toBe('buildpack');
    expect(query().getAll('severity')).toEqual(['HIGH']);
    expect(callsTo(host, '/v1/buildpacks')).toHaveLength(1);
    // The summary does not reload for a view change.
    expect(callsTo(host, '/v1/summary')).toHaveLength(1);
  });

  // The menu entry shows the same page again, so it does not ask afresh.
  it('asks for the endpoints again with Retry when they could not be listed', async () => {
    const asks: ReturnType<typeof deferred>[] = [];
    let down = true;
    const host = new Host(answers({ '/v1/summary': () => summary(3) }));
    host.foundations = async () => {
      const gate = deferred();
      asks.push(gate);
      await gate.promise;
      if (down) {
        throw new HostError(500, null, 'no database');
      }
      return listed([foundation('a')]);
    };
    const harness = await create(host);
    void harness.navigateByUrl('/vulnscan');
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    const retry = () => one(harness, '[data-test="listing-retry"]');
    const alert = () => texts(harness, '[data-test="load-error"]').join();
    const status = () => texts(harness, '[role="status"]')[0];
    const failed = 'The Cloud Foundry endpoints with a scanner could not be listed: no database';
    expect(retry()).toBeNull();
    expect(status()).toBe('Asking the scanners…');

    asks[0].resolve();
    await settle(harness);
    expect([alert(), status()]).toEqual([failed, '']);
    expect(one(harness, '[data-test="load-error"]')!.getAttribute('role')).toBe('alert');
    const button = retry()!;
    expect(button.textContent!.trim()).toBe('Retry');
    button.focus();
    button.click();

    // It stays, off, and its place in the page with it. The alert gives
    // up its text, so that the same one is spoken when it fails again.
    await vi.waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
    expect([alert(), status()]).toEqual(['', 'Asking the scanners…']);
    button.click();
    expect(asks).toHaveLength(2);
    asks[1].resolve();
    await settle(harness);
    expect([alert(), status()]).toEqual([failed, '']);
    expect([retry(), button.getAttribute('aria-disabled'), document.activeElement]).toEqual([button, null, button]);

    down = false;
    button.click();
    await vi.waitFor(() => expect(asks).toHaveLength(3));
    asks[2].resolve();
    await settle(harness);
    expect([retry(), one(harness, '[data-test="load-error"]')]).toEqual([null, null]);
    // The button went: focus is at the page's heading, not lost (WCAG 2.4.3).
    expect(document.activeElement).toBe(one(harness, 'h1'));
    expect(texts(harness, '[data-test="affected-total"]')).toEqual(['3 droplets affected, in 3 apps']);
  });

  it('shows the scanner-less message when no connected CF has a scanner', async () => {
    const harness = await render('/vulnscan', new Host(answers(), listed([], 1)));
    expect(texts(harness, '[data-test="no-scanner"]')).toEqual(['No connected Cloud Foundry endpoint has a scanner']);
    expect(texts(harness, '[data-test="unserved"]')).toEqual(['1 connected Cloud Foundry endpoint has no scanner']);
  });

  describe('runtimes that could not be read', () => {
    const WHOLE = ' (all that you can see, whatever the filters)';
    const lines = (harness: RouterTestingHarness) => texts(harness, '[data-test="coverage-alert"]');
    const spoken = (harness: RouterTestingHarness) => texts(harness, '[role="alert"]');
    const total = (harness: RouterTestingHarness) => texts(harness, '[data-test="unread-runtimes"]');
    const down = () => { throw new HostError(502, 'unreachable', 'down'); };
    const FAILED = 'CF a: its unreadable programs could not be counted';

    it.each([
      [3, ['CF a: 3 running droplets have a program whose version could not be read. These programs were not checked, so their vulnerabilities are not counted']],
      [1, ['CF a: 1 running droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted']],
      [0, []],
    ])('names a CF with %i of them, and counts them with the totals', async (n, expected) => {
      const harness = await render('/vulnscan', new Host(answers({ [COVERAGE]: () => unparsed(n) }), listed([foundation('a')])));

      expect(lines(harness)).toEqual(expected);
      expect(spoken(harness)).toEqual([expected.join('')]);
      expect(!!one(harness, '[role="group"][aria-label="Incomplete coverage"]')).toBe(expected.length > 0);
      expect(total(harness)).toEqual([`Running droplets with an unreadable program: ${n}${WHOLE}`]);
      expect(one(harness, '[data-test="by-severity"]')!.nextElementSibling!.getAttribute('data-test')).toBe('unread-runtimes');
      expect(Array.from(harness.fixture.nativeElement.querySelectorAll('[data-test="show-programs"]')).map(l => (l as HTMLElement).getAttribute('href')))
        .toEqual(n > 0 ? ['/vulnscan/unread'] : []);
    });

    it('has no way to programs when the lines are about something else', async () => {
      const harness = await render('/vulnscan', new Host(answers({ '/v1/findings': down }), listed([foundation('a')])));

      expect(lines(harness)).toHaveLength(1);
      expect(one(harness, '[data-test="show-programs"]')).toBeNull();
    });

    it('says when they could not be counted, with a dash and never 0', async () => {
      const harness = await render('/vulnscan', new Host(answers({ [COVERAGE]: down }), listed([foundation('a')])));

      expect(lines(harness)).toEqual([FAILED]);
      expect(spoken(harness)).toEqual([FAILED]);
      expect(total(harness)).toEqual(['Running droplets with an unreadable program: —']);
    });

    it('adds up the CFs that answered, and says that one did not', async () => {
      const host = new Host(
        answers({ [`a ${COVERAGE}`]: () => unparsed(2), [`b ${COVERAGE}`]: () => unparsed(1), [`c ${COVERAGE}`]: down }),
        listed([foundation('a'), foundation('b'), foundation('c')]),
      );
      const harness = await render('/vulnscan', host);

      expect(total(harness)).toEqual([`Running droplets with an unreadable program: 3, counting only the Cloud Foundry endpoints that could be read${WHOLE}`]);
      expect(lines(harness)).toEqual([
        'CF a: 2 running droplets have a program whose version could not be read. These programs were not checked, so their vulnerabilities are not counted',
        'CF b: 1 running droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted',
        'CF c: its unreadable programs could not be counted',
      ]);
    });

    it('gives a CF that answered nothing its one line', async () => {
      const host = new Host(answers({ '/v1/summary': down, '/v1/findings': down, [COVERAGE]: down }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);

      expect(lines(harness)).toEqual(['CF a: unreachable']);
    });

    it.each([
      ['list', '/vulnscan', '/v1/findings', 'CF a: its list could not be read in full'],
      ['app counts', '/vulnscan?show=statistics', '/v1/apps', 'CF a: its apps could not be counted'],
    ])('says it as well when the %s failed and the totals did not', async (_name, url, path, line) => {
      const harness = await render(url, new Host(answers({ [path]: down, [COVERAGE]: down }), listed([foundation('a')])));

      expect(lines(harness)).toEqual([line, FAILED]);
      expect(spoken(harness)).toEqual([line + FAILED]);
    });

    it('asks once a visit, whatever the filters and the view', async () => {
      const host = new Host(answers({ [COVERAGE]: () => unparsed(1) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      const before = [lines(harness), total(harness)];

      await click(harness, box(harness, 'severity-LOW'));
      await click(harness, one(harness, '[data-test="view-cve"]'));

      expect(callsTo(host, COVERAGE)).toHaveLength(1);
      expect([lines(harness), total(harness)]).toEqual(before);
    });

    it('shows no count with nothing to ask for totals, and the line all the same', async () => {
      const host = new Host(answers({ [COVERAGE]: () => unparsed(1) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?severity=none', host);

      expect(total(harness)).toEqual([]);
      expect(lines(harness)).toHaveLength(1);
    });

    it('shows no count when no scanner was asked for totals', async () => {
      const host = new Host(answers({ [COVERAGE]: () => unparsed(1) }), listed([foundation('a')]));
      const harness = await render('/vulnscan?cf=off', host);

      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['Droplets affected: — (no scanner was asked)']);
      expect(total(harness)).toEqual([]);
      expect(lines(harness)).toContain('CF a: 1 running droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted');
    });

    it('asks again on Retry when they could not be counted, and keeps what it shows until then', async () => {
      let up = false;
      const gate = deferred();
      const host = new Host(
        answers({
          '/v1/summary': () => (up ? summary(3) : down()),
          [COVERAGE]: () => (up ? gate.promise.then(() => unparsed(0)) : down()),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      expect(lines(harness)).toEqual(['CF a: its totals could not be read']);
      const heard = listen(harness, '[role="alert"]');

      up = true;
      one(harness, '[data-test="totals-retry"]')!.click();
      await vi.waitFor(() => expect(texts(harness, '[data-test="affected-total"]')).toEqual(['3 droplets affected, in 3 apps']));

      // The totals are back, the count is still being read.
      expect(callsTo(host, COVERAGE)).toHaveLength(2);
      expect(total(harness)).toEqual(['Running droplets with an unreadable program: —']);
      expect(lines(harness)).toEqual([]);

      gate.resolve();
      await settle(harness);
      expect(total(harness)).toEqual([`Running droplets with an unreadable program: 0${WHOLE}`]);
      expect(lines(harness)).toEqual([]);
      expect(heard).toEqual([]);
    });

    it('asks again when the filters change and it could not be counted', async () => {
      let up = false;
      const gate = deferred();
      const host = new Host(
        answers({
          '/v1/summary': () => (up ? summary(3) : down()),
          [COVERAGE]: () => (up ? gate.promise.then(() => unparsed(0)) : down()),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);
      const heard = listen(harness, '[role="alert"]');

      up = true;
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(texts(harness, '[data-test="affected-total"]')).toEqual(['3 droplets affected, in 3 apps']));

      // The totals are back, the count is still being read.
      expect(callsTo(host, COVERAGE)).toHaveLength(2);
      expect(lines(harness)).toEqual([]);

      gate.resolve();
      await settle(harness);
      expect(callsTo(host, COVERAGE)).toHaveLength(2);
      expect(total(harness)).toEqual([`Running droplets with an unreadable program: 0${WHOLE}`]);
      expect(lines(harness)).toEqual([]);
      expect(heard).toEqual([]);
    });

    it('takes its line away on a filter change that brings the count', async () => {
      let up = false;
      const host = new Host(answers({ [COVERAGE]: () => (up ? unparsed(0) : down()) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);
      expect(lines(harness)).toEqual([FAILED]);

      up = true;
      await click(harness, box(harness, 'severity-LOW'));

      expect(callsTo(host, COVERAGE)).toHaveLength(2);
      expect(lines(harness)).toEqual([]);
      expect(spoken(harness)).toEqual(['']);
      expect(total(harness)).toEqual([`Running droplets with an unreadable program: 0${WHOLE}`]);
    });

    it('asks once when the filters change while Retry is still asking', async () => {
      let up = false;
      const gate = deferred();
      const host = new Host(
        answers({
          '/v1/summary': () => (up ? summary(3) : down()),
          [COVERAGE]: () => (up ? gate.promise.then(() => unparsed(0)) : down()),
        }),
        listed([foundation('a')]),
      );
      const harness = await render('/vulnscan', host);

      up = true;
      one(harness, '[data-test="totals-retry"]')!.click();
      await vi.waitFor(() => expect(callsTo(host, COVERAGE)).toHaveLength(2));
      box(harness, 'severity-LOW').click();
      await vi.waitFor(() => expect(callsTo(host, '/v1/summary')).toHaveLength(3));
      gate.resolve();
      await settle(harness);

      expect(callsTo(host, COVERAGE)).toHaveLength(2);
      expect(total(harness)).toEqual([`Running droplets with an unreadable program: 0${WHOLE}`]);
    });

    it('speaks of a load on Retry only once the count asked again is there', async () => {
      let again = false;
      const gate = deferred();
      const host = new Host(
        answers({
          'a /v1/summary': down,
          'b /v1/summary': () => (again ? down() : summary(1)),
          [`a ${COVERAGE}`]: () => (again ? gate.promise.then(() => unparsed(1)) : down()),
        }),
        listed([foundation('a'), foundation('b')]),
      );
      const harness = await render('/vulnscan', host);
      const first = 'CF a: its totals could not be read';
      const second = 'CF b: its totals could not be read';
      const heard = listen(harness, '[role="alert"]');

      again = true;
      one(harness, '[data-test="totals-retry"]')!.click();
      await vi.waitFor(() => expect(lines(harness)).toEqual([first, second]));
      expect(spoken(harness)).toEqual([first]);
      expect(heard).toEqual([]);

      gate.resolve();
      await settle(harness);
      const unread = 'CF a: 1 running droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted';
      expect(heard).toEqual([first + second + unread]);
    });

    it('does not ask again on Retry when they were counted', async () => {
      const host = new Host(answers({ '/v1/summary': down, [COVERAGE]: () => unparsed(1) }), listed([foundation('a')]));
      const harness = await render('/vulnscan', host);

      await click(harness, one(harness, '[data-test="totals-retry"]'));

      expect(callsTo(host, '/v1/summary')).toHaveLength(2);
      expect(callsTo(host, COVERAGE)).toHaveLength(1);
    });

    it('holds back neither the totals nor the list, and speaks once it is there', async () => {
      const gate = deferred();
      const host = new Host(
        answers({ '/v1/summary': () => summary(3), '/v1/findings': down, [COVERAGE]: () => gate.promise.then(() => unparsed(1)) }),
        listed([foundation('a')]),
      );
      const harness = await create(host);
      void harness.navigateByUrl('/vulnscan');
      const noList = 'CF a: its list could not be read in full';
      await vi.waitFor(() => expect(lines(harness)).toEqual([noList]));
      expect(texts(harness, '[data-test="affected-total"]')).toEqual(['3 droplets affected, in 3 apps']);
      expect(total(harness)).toEqual([]);
      expect(spoken(harness)).toEqual(['']);
      const heard = listen(harness, '[role="alert"]');

      gate.resolve();
      await settle(harness);

      // That CF has its line for a failure already; the droplets are another matter.
      const unread = 'CF a: 1 running droplet has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted';
      expect(lines(harness)).toEqual([noList, unread]);
      expect(heard).toEqual([noList + unread]);
      expect(total(harness)).toEqual([`Running droplets with an unreadable program: 1${WHOLE}`]);
    });
  });
});
