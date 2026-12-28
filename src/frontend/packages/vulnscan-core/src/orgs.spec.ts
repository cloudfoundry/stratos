import { describe, expect, it } from 'vitest';
import { FakeHost, foundation, untilAborted } from '../testing/fake-host';
import type { OrgSummaries, OrgSummary } from './api';
import { HostError } from './host';
import { loadOrgs, orgTotals, vulnsOf } from './orgs';
import { EVERY, SEVERITIES, type Filters } from './query';

const a = foundation('a');
const b = foundation('b');
const filters: Filters = { foundations: EVERY, orgs: EVERY, spaces: EVERY, apps: EVERY, severities: [...SEVERITIES], droplets: ['running'], vulnIds: [] };

function org(name: string, cves: number[], over: Partial<OrgSummary> = {}): OrgSummary {
  return {
    org_guid: `guid-${name}`, org_name: name, apps: { total: 3, affected: cves.length > 0 ? 2 : 0 },
    instances: { set: { total: 5, affected: 4 }, running: { total: 4, affected: 3 }, unknown_apps: 0 },
    app_run_states: { running: 3 }, app_states: {}, db_stale_apps: 0, by_severity: { HIGH: 40 }, also_reported: 0, fixable: 1, cves, ...over,
  };
}

function answer(cves: [string, string, boolean][], orgs: OrgSummary[]): OrgSummaries {
  return {
    cf: '', as_of: '2026-12-28T15:44:17Z', last_pass_ok: true,
    cves: cves.map(([vuln_id, severity, fix_available], i) => ({ vuln_id, severity, fix_available, orgs: orgs.filter(o => o.cves?.includes(i)).length })) as OrgSummaries['cves'],
    orgs,
  };
}

const load = (give: (id: string) => unknown, fs = [a, b], f = filters) => {
  const host = new FakeHost(call => give(call.id));
  return { host, view: loadOrgs(host, fs, f, new AbortController().signal) };
};

describe('loadOrgs', () => {
  it('asks each CF once, for every org whatever the filter for orgs names', async () => {
    const twin = { ...a, id: 'a2' };
    const f: Filters = { ...filters, orgs: { but: false, values: [{ foundation: 'a', value: 'x' }] }, severities: ['HIGH'], droplets: ['failed'] };
    const { host, view } = load(() => answer([], []), [a, twin, b], f);
    await view;
    expect(host.calls.map(c => [c.id, c.method, c.path, c.body])).toEqual([
      ['a', 'POST', '/v1/org-summaries', { cf: a.apiUrl, droplets: ['failed'], severities: ['HIGH'] }],
      ['b', 'POST', '/v1/org-summaries', { cf: b.apiUrl, droplets: ['failed'], severities: ['HIGH'] }],
    ]);
  });

  it('asks only the CFs chosen', async () => {
    const { host, view } = load(() => answer([], []), [a, b], { ...filters, foundations: { but: true, values: ['a'] } });
    await view;
    expect(host.calls.map(c => [c.id, c.body])).toEqual([['b', { cf: b.apiUrl, droplets: ['running'] }]]);
  });

  it('gives each org its vulnerabilities, counted once each by severity', async () => {
    const { view } = load(() => answer([['CVE-1', 'CRITICAL', true], ['CVE-2', 'HIGH', false], ['CVE-3', 'HIGH', true]], [org('x', [0, 2]), org('y', [1, 2]), org('z', [])]), [a]);
    const { orgs, vulns } = await view;
    expect(orgs.map(o => [o.org_name, o.vulns, o.bySeverity, o.fixable])).toEqual([
      ['x', ['CVE-1', 'CVE-3'], { CRITICAL: 1, HIGH: 1 }, 2],
      ['y', ['CVE-2', 'CVE-3'], { HIGH: 2 }, 1],
      ['z', [], {}, 0],
    ]);
    expect(vulns.map(v => [v.vuln_id, v.orgNames])).toEqual([['CVE-1', ['x']], ['CVE-2', ['y']], ['CVE-3', ['x', 'y']]]);
  });

  it('makes one vulnerability of the same on two CFs: the worst severity, any fix, the orgs of both', async () => {
    const { view } = load(id => (id === 'a' ? answer([['CVE-1', 'LOW', false]], [org('x', [0])]) : answer([['CVE-0', 'LOW', false], ['CVE-1', 'HIGH', true]], [org('x', [0, 1]), org('y', [1])])));
    const { orgs, vulns } = await view;
    expect(vulns).toEqual([
      { vuln_id: 'CVE-1', severity: 'HIGH', fix_available: true, orgNames: ['x (CF a)', 'x (CF b)', 'y (CF b)'] },
      { vuln_id: 'CVE-0', severity: 'LOW', fix_available: false, orgNames: ['x (CF b)'] },
    ]);
    // Its row in the one table and its count in the other are of one severity.
    expect(orgs.map(o => [o.foundation.id, o.org_name, o.bySeverity])).toEqual([['a', 'x', { HIGH: 1 }], ['b', 'x', { LOW: 1, HIGH: 1 }], ['b', 'y', { HIGH: 1 }]]);
  });

  it('tells a scanner without the call from one that failed', async () => {
    const { view } = load(id => {
      throw id === 'a' ? new HostError(404, null, '404 page not found', false) : new HostError(404, 'not_served', 'no registered scanner serves this Cloud Foundry');
    });
    const { outcomes, tooOld } = await view;
    expect(tooOld).toEqual([a]);
    expect(outcomes.map(o => [o.foundation.id, o.ok])).toEqual([['b', false]]);
  });

  it.each<[string, unknown]>([
    ['no list of vulnerabilities', { ...answer([], []), cves: null }],
    ['no list of orgs', { ...answer([], []), orgs: undefined }],
    ['an org without its vulnerabilities', answer([], [org('x', [], { cves: undefined })])],
    ['an org with a vulnerability that is not in the list', answer([['CVE-1', 'HIGH', true]], [org('x', [1])])],
    ['an org without its instances', answer([], [org('x', [], { instances: undefined })])],
    ['nothing', null],
  ])('counts an answer with %s as failed', async (_, value) => {
    const { outcomes, orgs } = await load(() => value, [a]).view;
    expect(outcomes.map(o => !o.ok && o.coverage)).toEqual(['unread']);
    expect(orgs).toEqual([]);
  });

  it('rejects when it is given up', async () => {
    const stop = new AbortController();
    const view = loadOrgs(new FakeHost(call => untilAborted(call.signal)), [a], filters, stop.signal);
    stop.abort();
    await expect(view).rejects.toThrow();
  });
});

describe('vulnsOf', () => {
  it('has the vulnerabilities of the orgs given, each with every org that has it, by name', async () => {
    const { view } = load(() => answer([['CVE-1', 'HIGH', true], ['CVE-2', 'LOW', true]], [org('org-10', [0]), org('org-9', [0]), org('b', [1])]), [a]);
    const { orgs, vulns } = await view;
    expect(vulnsOf(orgs.filter(o => o.org_name === 'org-9'), vulns).map(v => [v.vuln_id, v.orgNames])).toEqual([['CVE-1', ['org-9', 'org-10']]]);
  });
});

describe('orgTotals', () => {
  it('adds up the orgs, and counts a vulnerability of two orgs once', async () => {
    const { view } = load(() => answer([['CVE-1', 'CRITICAL', true], ['CVE-2', 'HIGH', false]], [
      org('x', [0, 1]), org('y', [0], { instances: { set: { total: 1, affected: 1 }, running: { total: 0, affected: 0 }, unknown_apps: 2 } }), org('z', []),
    ]), [a]);
    const { orgs, vulns } = await view;
    expect(orgTotals(orgs, vulns)).toEqual({
      orgs: { total: 3, affected: 2 }, apps: { total: 9, affected: 4 }, instances: { set: { total: 11, affected: 9 }, running: { total: 8, affected: 6 }, unknown_apps: 2 },
      vulns: 2, fixable: 1, bySeverity: { CRITICAL: 1, HIGH: 1 },
    });
    expect(orgTotals(orgs.slice(1), vulns)).toMatchObject({ orgs: { total: 2, affected: 1 }, vulns: 1, fixable: 1, bySeverity: { CRITICAL: 1 } });
  });
});
