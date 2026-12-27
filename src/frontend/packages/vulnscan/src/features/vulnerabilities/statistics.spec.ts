import { describe, expect, it } from 'vitest';
import { AppOf, Buildpack, CVE, Foundation, MergedRow, Outcome, Package, Severity, Summary, SummaryView } from '@stratosui/vulnscan-core';

import { foundation } from '../../../../vulnscan-core/testing/fake-host';
import { Card, Facts, nothingFound, statistics } from './statistics';

const [A, B] = [foundation('a'), foundation('b')];

const row = (over: Partial<MergedRow> = {}): MergedRow => ({
  foundation: 'a', app_guid: 'g1', app_name: 'web', cf: '', droplet_guid: 'd', engines: ['trivy', 'grype'], fixed: '1.1', headline: true, installed: '1.0',
  link: '', locations: null, org_name: 'shop', owner: 'app', package: 'pkg', severity: 'HIGH', severity_source: '', space_name: 'prod', vuln_id: 'CVE-2026-1', ...over,
});
const app = (name: string, by_severity: Record<string, number>, over: Partial<AppOf> = {}): AppOf => ({
  foundation: 'a', also_reported: 0, app_guid: `g-${name}`, app_name: name, by_severity, droplets: 1, engines: [], org_guid: 'o1', org_name: 'shop', space_name: 'prod', ...over,
});
const pkg = (name: string, installed: string, by_severity: Record<string, number>, over: Partial<Package> = {}): Package =>
  ({ also_reported: 0, apps: 1, by_severity, droplets: 1, engines: ['grype'], installed, name, vuln_ids: 1, ...over });
const cve = (vuln_id: string, severity: Severity, droplets: number, over: Partial<CVE> = {}): CVE =>
  ({ apps: 1, droplets, engines: ['grype'], fix_available: false, headline: true, orgs: 1, severity, vuln_id, ...over });

function summary(...cfs: [Foundation, Record<string, number> | null][]): SummaryView {
  const outcomes = cfs.map(([foundation, by_severity]): Outcome<Summary> => (by_severity
    ? { foundation, ok: true, value: { affected_apps: 2, affected_droplets: { running: 3, deployable: 5, failed: 0 }, also_reported: 0, app_states: {}, by_severity, db_stale_apps: 0, scope: 'visible' } }
    : { foundation, ok: false, coverage: 'unreachable', message: '' }));
  const bySeverity = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, NEGLIGIBLE: 0, UNKNOWN: 0 };
  for (const [, by] of cfs) {
    for (const s of Object.keys(by ?? {}) as Severity[]) {
      bySeverity[s] += by![s];
    }
  }
  return { bySeverity, affectedApps: 2, groups: ['running'], affectedDroplets: { running: 3, deployable: 5, failed: 0 }, alsoReported: 0, outcomes, incomplete: outcomes.filter(o => !o.ok) };
}

const facts = (over: Partial<Facts>): Facts => ({
  kind: 'app', columns: [], rows: [], part: 'all', leftOut: new Set(), partial: false,
  summary: summary([A, { HIGH: 1 }]), summaryReading: false, apps: { apps: [], tooOld: [], incomplete: [] }, appsReading: false,
  packages: undefined, packagesReading: false, packagesPartial: false,
  foundations: [A], missing: false, order: 'newest', appLink: (cf, guid) => `/${cf}/${guid}`, ...over,
});

const card = (over: Partial<Facts>, id: string): Card =>
  statistics(facts({ columns: [{ key: id, header: id }], ...over })).flatMap(group => group.cards).find(c => c.id === id)!;
const lines = (list: Card['lines'] = []) => list.map(l => [l.text, l.value]);

describe('the apps and orgs with the most critical', () => {
  const apps = [
    app('a1', { CRITICAL: 3 }), app('a2', { CRITICAL: 2 }), app('a3', { CRITICAL: 1, HIGH: 9 }, { org_guid: 'o2', org_name: 'tools' }),
    app('a4', { HIGH: 14, LOW: 1 }, { org_guid: 'o3', org_name: 'late' }), app('a5', { LOW: 2 }), app('a6', { CRITICAL: 0, HIGH: 1 }), app('a7', { MEDIUM: 1 }),
  ];
  const given = { apps: { apps, tooOld: [], incomplete: [] } };

  it('lists five, sums up the rest, and has them all', () => {
    const top = card(given, 'top-apps');
    expect(lines(top.lines)).toEqual([
      ['a1', '3 critical'], ['a2', '2 critical'], ['a3', '1 critical'], ['a4', '0 critical, 14 high'], ['a6', '0 critical, 1 high'], ['2 more', '0 critical, 1 medium'],
    ]);
    expect(top.all).toHaveLength(7);
    expect(top.notes).toEqual(['7 apps']);
    expect(top.lines[0]).toMatchObject({ link: '/a/g-a1', cf: undefined });

    const orgs = card(given, 'top-orgs');
    expect(lines(orgs.lines)).toEqual([['shop', '5 critical'], ['tools', '1 critical'], ['late', '0 critical, 14 high']]);
    expect(orgs.all).toBeUndefined();
    expect(orgs.notes).toEqual(['3 orgs']);
  });

  it('has the org and space of each app, so that two of the same name are told apart', () => {
    const two = [app('web', { HIGH: 1 }), app('web', { HIGH: 1 }, { app_guid: 'g2', space_name: 'test' })];
    const top = card({ apps: { apps: two, tooOld: [], incomplete: [] } }, 'top-apps');
    expect(top.lines.map(l => [l.text, l.place])).toEqual([['web', { org: 'shop', space: 'prod' }], ['web', { org: 'shop', space: 'test' }]]);
  });

  it('names the CF of each when there are several', () => {
    const two = [app('web', { HIGH: 1 }), app('web', { HIGH: 1 }, { foundation: 'b' })];
    const top = card({ foundations: [A, B], apps: { apps: two, tooOld: [], incomplete: [] } }, 'top-orgs');
    expect(top.lines.map(l => [l.text, l.cf])).toEqual([['shop', 'CF a'], ['shop', 'CF b']]);
  });

  it('says which CFs are not counted, and why', () => {
    const failed: Outcome<never> = { foundation: B, ok: false, coverage: 'unreachable', message: '' };
    expect(card({ apps: { apps, tooOld: [A], incomplete: [failed] } }, 'top-apps').notes).toEqual([
      '7 apps of the Cloud Foundry endpoints that could be read', 'The scanner of CF a is too old to count apps. Update it to see them.',
    ]);
    const none = card({ apps: { apps: [], tooOld: [A], incomplete: [] } }, 'top-apps');
    expect(none).toMatchObject({ lines: [], notes: ['The scanner of CF a is too old to count apps. Update it to see them.'] });
    expect(card({ apps: { apps: [], tooOld: [], incomplete: [failed] } }, 'top-apps')).toMatchObject({ lines: [], notes: ['The apps could not be counted'] });
    expect(card({ apps: undefined, appsReading: true }, 'top-apps')).toMatchObject({ lines: [], notes: ['Counting…'] });
  });
});

describe('all findings', () => {
  it('gives the totals, and on By app what only every row can tell', () => {
    const given = { summary: summary([A, { HIGH: 4 }]), apps: { apps: [app('a', { HIGH: 4 })], tooOld: [], incomplete: [] } };
    expect(lines(card({ ...given, kind: 'cve' }, 'all').lines)).toEqual([['Findings', '4'], ['Apps', '2'], ['Orgs', '1'], ['Droplets', '3']]);
    const rows = [row(), row({ app_guid: 'g2' }), row({ vuln_id: 'CVE-2026-2', fixed: '' }), row({ installed: '2.0' })];
    expect(lines(card({ ...given, rows }, 'all').lines).slice(4)).toEqual([
      ['Different vulnerabilities', '2'], ['Different packages', '2'], ['Fix known', '3'], ['No fix known', '1'],
    ]);
    expect(card({ ...given, rows, part: 'maxed' }, 'all').lines).toHaveLength(4);
    // The findings of CF a are in the totals, and its rows are not all here.
    expect(card({ ...given, rows, leftOut: new Set(['a']), partial: true }, 'all').lines).toHaveLength(4);
    // CF b is in neither.
    expect(card({ ...given, rows, leftOut: new Set(['b']), partial: true }, 'all').lines).toHaveLength(8);
  });

  it('has no number of orgs when no scanner can count them, and no 0 for totals not read', () => {
    expect(lines(card({ apps: { apps: [], tooOld: [A], incomplete: [] } }, 'all').lines)[2]).toEqual(['Orgs', '—']);
    expect(card({ summary: undefined }, 'all')).toMatchObject({ lines: [], notes: ['The totals could not be read'] });
  });

  it('is nothing at all without a finding', () => {
    expect(nothingFound(facts({ summary: summary([A, {}]) }))).toBe(true);
    expect(nothingFound(facts({ summary: summary([A, {}], [B, null]) }))).toBe(false);
    expect(nothingFound(facts({}))).toBe(false);
    const nothing = { summary: summary([A, {}]) };
    expect(nothingFound(facts({ ...nothing, missing: true }))).toBe(false);
    expect(nothingFound(facts({ ...nothing, summaryReading: true }))).toBe(false);
    expect(nothingFound(facts({ ...nothing, appsReading: true }))).toBe(false);
    expect(card({ ...nothing, missing: true }, 'top-apps').notes).toEqual(['0 apps of the Cloud Foundry endpoints that could be read']);
  });
});

describe('the cards of By app', () => {
  it('has a card per column on show, in their order, but for App', () => {
    const columns = ['severity', 'app', 'package'].map(key => ({ key, header: key.toUpperCase() }));
    const groups = statistics(facts({ columns }));
    expect(groups.map(g => [g.title, g.cards.map(c => c.id)])).toEqual([
      ['All findings', ['top-apps', 'top-orgs', 'all']], ['By column', ['severity', 'package']],
    ]);
    expect(groups[1].cards[0].title).toBe('SEVERITY');
  });

  it('counts findings, the most first, then the more critical, then by name', () => {
    const rows = [
      row({ package: 'p10' }), row({ package: 'p2' }), row({ package: 'crit', severity: 'CRITICAL' }),
      row({ package: 'two' }), row({ package: 'two', app_guid: 'g2' }), row({ package: 'x' }), row({ package: 'y', severity: 'LOW' }),
    ];
    const c = card({ rows }, 'package');
    expect(lines(c.lines)).toEqual([['two 1.0', '2'], ['crit 1.0', '1'], ['p2 1.0', '1'], ['p10 1.0', '1'], ['x 1.0', '1'], ['1 more', '1']]);
    expect(c.notes).toEqual(['6 different; findings for each']);
    expect(lines(card({ rows: [row({ fixed: '' }), row({ fixed: '3.0, 2.0' })] }, 'fixed').lines)).toEqual([['2.0, 3.0', '1'], ['no fix known', '1']]);
    expect(lines(card({ rows: [row()] }, 'engines').lines)).toEqual([['grype, trivy', '1']]);
  });

  it('puts the newest vulnerability first, or the one with most findings', () => {
    const ids = ['GHSA-2222-3333-4444', 'CVE-2025-9', 'CVE-2026-1534', 'CVE-2026-11497', 'CVE-2025-9'];
    const rows = ids.map(vuln_id => row({ vuln_id }));
    expect(lines(card({ rows }, 'vuln').lines).map(l => l[0])).toEqual(['CVE-2026-11497', 'CVE-2026-1534', 'CVE-2025-9', 'GHSA-2222-3333-4444']);
    expect(card({ rows, order: 'most' }, 'vuln')).toMatchObject({ orders: true, lines: [{ text: 'CVE-2025-9', value: '2' }, {}, {}, {}] });
  });

  it('takes the severities and the CFs from the totals, so that they agree with the heading', () => {
    const given = { foundations: [A, B], summary: summary([A, { LOW: 2, CRITICAL: 1 }], [B, { HIGH: 9 }]) };
    expect(lines(card(given, 'severity').lines)).toEqual([['CRITICAL', '1'], ['HIGH', '9'], ['LOW', '2']]);
    expect(card(given, 'severity').notes).toEqual(['3 different; findings for each']);
    expect(card(given, 'cf').notes).toEqual(['2 different; findings for each']);
    expect(lines(card(given, 'cf').lines)).toEqual([['CF b', '9'], ['CF a', '3']]);
    const partial = card({ ...given, summary: summary([A, { LOW: 2 }], [B, null]) }, 'cf');
    expect(lines(partial.lines)).toEqual([['CF a', '2'], ['CF b', '—']]);
    expect(partial.notes.at(-1)).toBe('Of the Cloud Foundry endpoints that could be read');
  });

  it('counts the spaces, the most critical first', () => {
    const rows = [row({ space_name: 'test' }), row({ space_name: 'test' }), row({ severity: 'CRITICAL' })];
    const c = card({ rows }, 'place');
    expect(lines(c.lines)).toEqual([['shop / prod', '1 critical'], ['shop / test', '0 critical, 2 high']]);
    expect(c.lines.map(l => l.place)).toEqual([{ org: 'shop', space: 'prod' }, { org: 'shop', space: 'test' }]);
    expect(c.spoken).toBe('Org and space');
  });

  it('leaves out a CF whose rows broke off, and says so', () => {
    const c = card({ rows: [row(), row({ foundation: 'b', package: 'other' })], leftOut: new Set(['b']), partial: true }, 'package');
    expect(lines(c.lines)).toEqual([['pkg 1.0', '1']]);
    expect(c.notes).toEqual(['1 different; findings for each', 'Of the Cloud Foundry endpoints that could be read']);
  });

  it('counts nothing, rather than 0, when that was the only CF', () => {
    for (const id of ['place', 'vuln', 'package', 'fixed', 'engines']) {
      expect(card({ rows: [row()], leftOut: new Set(['a']), partial: true }, id)).toMatchObject({ lines: [], notes: ['The findings could not be read in full'] });
    }
  });

  it('above the limit counts what the scanners count, and no more', () => {
    const given: Partial<Facts> = {
      part: 'maxed', rows: [row()], apps: { apps: [app('a', { HIGH: 2 }), app('b', { CRITICAL: 1 }, { space_name: 'test' })], tooOld: [], incomplete: [] },
      packages: [pkg('p', '1', { HIGH: 2, LOW: 1 })],
    };
    expect(lines(card(given, 'place').lines)).toEqual([['shop / test', '1 critical'], ['shop / prod', '0 critical, 2 high']]);
    expect(card(given, 'place').lines[0].place).toEqual({ org: 'shop', space: 'test' });
    expect(lines(card(given, 'package').lines)).toEqual([['p 1', '3']]);
    expect(card({ ...given, packages: undefined, packagesReading: true }, 'package').notes).toEqual(['Counting…']);
    for (const id of ['vuln', 'fixed', 'engines']) {
      expect(card(given, id)).toMatchObject({ lines: [], notes: ['Too many findings to count here. Narrow the filters to see this.'] });
    }
    expect(card({ ...given, part: 'first' }, 'vuln')).toMatchObject({ lines: [], notes: ['Counting…'] });
  });
});

describe('the cards of the other lists', () => {
  const packages = [pkg('p', '1.0', { HIGH: 3 }, { apps: 7, vuln_ids: 2 }), pkg('p', '2.0', { CRITICAL: 1 }, { apps: 7 }), pkg('q', '1.0', { LOW: 5 }, { engines: ['trivy'] })];

  it('sums the findings of a package, and counts packages by engine', () => {
    const given: Partial<Facts> = { kind: 'package', rows: packages };
    expect(lines(card(given, 'name').lines)).toEqual([['q', '5'], ['p', '4']]);
    expect(lines(card(given, 'installed').lines)).toEqual([['1.0', '8'], ['2.0', '1']]);
    expect(card(given, 'engines')).toMatchObject({ notes: ['2 different; packages for each'], lines: [{ text: 'grype', value: '2' }, { text: 'trivy', value: '1' }] });
  });

  it('gives the highest and lowest of a column of numbers, and all of them', () => {
    const apps = card({ kind: 'package', rows: packages }, 'apps');
    expect(lines(apps.lines)).toEqual([['Highest', '7'], ['Highest for', '2 packages'], ['Lowest', '1']]);
    expect(lines(apps.all)).toEqual([['p 1.0', '7'], ['p 2.0', '7'], ['q 1.0', '1']]);
    expect(apps.notes).toEqual(['For each package']);
    expect(lines(card({ kind: 'package', rows: packages }, 'vulns').lines)).toEqual([['Highest', 'at least 2'], ['Highest for', 'p 1.0'], ['Lowest', 'at least 1']]);
    expect(card({ kind: 'package', rows: packages.slice(0, 1) }, 'apps').all).toBeUndefined();
  });

  it('counts vulnerabilities on By CVE, and the droplets of each', () => {
    const rows = [cve('CVE-2025-1', 'LOW', 9), cve('CVE-2026-1', 'HIGH', 2, { fix_available: true }), cve('CVE-2026-2', 'HIGH', 2)];
    const given: Partial<Facts> = { kind: 'cve', rows, summary: summary([A, { HIGH: 50 }]) };
    expect(card(given, 'vuln')).toMatchObject({ notes: ['3 different; droplets for each'], orders: true, lines: [{ text: 'CVE-2026-2', value: '2' }, {}, {}] });
    expect(lines(card(given, 'severity').lines)).toEqual([['HIGH', '2'], ['LOW', '1']]);
    expect(card(given, 'severity').notes).toEqual(['2 different; vulnerabilities for each']);
    expect(lines(card(given, 'fix').lines)).toEqual([['none known', '2'], ['available', '1']]);
    expect(lines(card(given, 'droplets').all)[0]).toEqual(['CVE-2025-1', '9']);
    // A droplet with two of them would count twice in a sum.
    const many = Array.from({ length: 7 }, (_, i) => cve(`CVE-2026-${i}`, 'LOW', 1));
    expect(lines(card({ ...given, rows: many }, 'vuln').lines).at(-1)).toEqual(['2 more', '']);
  });

  it('counts the findings of a buildpack, and buildpacks by version and stack', () => {
    const b = (name: string, version: string, HIGH: number): Buildpack =>
      ({ also_reported: 0, apps: 1, by_severity: { HIGH }, droplets: 1, engines: ['grype'], name, stack: '', version });
    const given: Partial<Facts> = { kind: 'buildpack', rows: [b('java', '1', 5), b('java', '2', 1), b('go', '1', 0)] };
    expect(lines(card(given, 'name').lines)).toEqual([['java', '6'], ['go', '0']]);
    expect(card(given, 'version')).toMatchObject({ notes: ['2 different; buildpacks for each'], lines: [{ text: '1', value: '2' }, { text: '2', value: '1' }] });
    expect(lines(card(given, 'stack').lines)).toEqual([['not given', '3']]);
  });
});
