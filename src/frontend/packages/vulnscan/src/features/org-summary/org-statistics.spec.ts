import { describe, expect, it } from 'vitest';
import { OrgRow, OrgVuln, Severity } from '@stratosui/vulnscan-core';

import { foundation } from '../../../../vulnscan-core/testing/fake-host';
import type { Card } from '../vulnerabilities/statistics';
import { OrgFacts, orgStatistics } from './org-statistics';

const [A, B] = [foundation('a'), foundation('b')];

const org = (org_name: string, vulns: string[], bySeverity: OrgRow['bySeverity'], over: Partial<OrgRow> = {}): OrgRow => ({
  foundation: A, org_guid: `g-${org_name}`, org_name, apps: { total: 1, affected: 1 }, runStates: { running: 1 }, checked: true, unscanned: 0, unread: 0, fixable: 0,
  instances: { set: { total: 1, affected: 1 }, running: { total: 1, affected: 1 }, unknown_apps: 0 }, vulns, bySeverity, ...over,
});
const vuln = (vuln_id: string, severity: Severity, fix_available = false): OrgVuln => ({ vuln_id, severity, fix_available, orgNames: [] });

const VULNS = [vuln('CVE-2026-1', 'CRITICAL', true), vuln('CVE-2026-2', 'HIGH'), vuln('CVE-2026-3', 'LOW', true)];
const facts = (over: Partial<OrgFacts> = {}): OrgFacts => ({
  orgs: [
    org('beta', ['CVE-2026-2', 'CVE-2026-3'], { HIGH: 1, LOW: 1 }, { runStates: { running: 2, stopped: 1 } }),
    org('alpha', ['CVE-2026-1', 'CVE-2026-2'], { CRITICAL: 1, HIGH: 1 }, { runStates: { failed: 1, paused: 1 } }),
    org('calm', [], {}, { runStates: { running: 4 } }),
  ],
  vulns: VULNS, foundations: [A], partial: false, view: 'org', ...over,
});
/** A card, its notes with plain spaces for the no-break ones. */
const card = (over: Partial<OrgFacts>, id: string): Card => {
  const found = orgStatistics(facts(over)).flatMap(g => g.cards).find(c => c.id === id)!;
  return { ...found, notes: found.notes.map(n => n.replace(/\u00a0/g, ' ')) };
};
const lines = (c: Card) => c.lines.map(l => [l.text, l.value]);

describe('orgStatistics', () => {
  it('has the group of the view first, and the same cards in both', () => {
    const titles = (view: OrgFacts['view']) => orgStatistics(facts({ view })).map(g => [g.title, g.cards.map(c => c.title)]);
    const orgs = ['Orgs', ['Orgs with the most critical', 'Apps now']];
    const vulns = ['Vulnerabilities', ['Vulnerabilities in the most orgs', 'Vulnerabilities with and without a fix']];
    expect(titles('org')).toEqual([orgs, vulns]);
    expect(titles('cve')).toEqual([vulns, orgs]);
  });

  it('puts the orgs with the most critical first, without those that have no vulnerability', () => {
    const c = card({}, 'top-orgs');
    expect([lines(c), c.notes]).toEqual([[['alpha', '1 critical'], ['beta', '0 critical, 1 high']], ['2 orgs with a vulnerability', 'Each vulnerability counts once per org']]);
  });

  it('has no sum of the orgs it leaves out, as they can have the same vulnerabilities', () => {
    const c = card({ orgs: [1, 2, 3, 4, 5, 6, 7].map(n => org(`o${n}`, ['CVE-2026-1'], { CRITICAL: 1 })) }, 'top-orgs');
    expect(lines(c).slice(4)).toEqual([['o5', '1 critical'], ['2 more', '']]);
    expect(c.all).toHaveLength(7);
  });

  it('counts the orgs of a vulnerability among those shown, the worst first where as many have it', () => {
    expect(lines(card({}, 'top-vulns'))).toEqual([['CVE-2026-2', '2'], ['CVE-2026-1', '1'], ['CVE-2026-3', '1']]);
    expect(lines(card({ orgs: [facts().orgs[0]], vulns: VULNS.slice(1) }, 'top-vulns'))).toEqual([['CVE-2026-2', '1'], ['CVE-2026-3', '1']]);
    expect(card({}, 'top-vulns').notes).toEqual(['3 different; orgs for each']);
  });

  it('shows five, says how many more there are without a sum of their orgs, and has them all', () => {
    const vulns = [1, 2, 3, 4, 5, 6, 7].map(n => vuln(`CVE-2026-${n}`, 'LOW'));
    const c = card({ vulns, orgs: [org('one', vulns.map(v => v.vuln_id), { LOW: 7 })] }, 'top-vulns');
    expect(lines(c).slice(4)).toEqual([['CVE-2026-5', '1'], ['2 more', '']]);
    expect(c.all).toHaveLength(7);
  });

  it('counts the vulnerabilities with and without a fix', () => {
    const c = card({}, 'fix');
    expect([lines(c), c.notes]).toEqual([[['Fix available', '2'], ['No fix known', '1']], ['3 vulnerabilities']]);
  });

  it('counts the apps by what they do, a state it cannot name as unknown', () => {
    const c = card({}, 'apps-now');
    expect(lines(c)).toEqual([['Running', '6'], ['Failed to start', '1'], ['Stopped', '1'], ['Unknown', '1']]);
    expect(c.notes).toEqual(["9 apps, as of the scanner's last check"]);
  });

  it('says so when nothing was found, no app is there or no app was checked yet', () => {
    const none = { orgs: [org('calm', [], {}, { runStates: {}, apps: { total: 0, affected: 0 } })], vulns: [] };
    expect(['top-orgs', 'top-vulns', 'fix', 'apps-now'].map(id => card(none, id))).toEqual([
      expect.objectContaining({ notes: ['No vulnerabilities found'], lines: [] }), expect.objectContaining({ notes: ['No vulnerabilities found'], lines: [] }),
      expect.objectContaining({ notes: ['No vulnerabilities found'], lines: [] }), expect.objectContaining({ notes: ['No apps'], lines: [] }),
    ]);
    const unchecked = org('new', [], {}, { runStates: {}, checked: false });
    const all = ['top-orgs', 'top-vulns', 'fix', 'apps-now'];
    expect(all.map(id => card({ orgs: [unchecked], vulns: [] }, id).notes)).toEqual(all.map(() => ['Not checked yet']));
    expect(all.map(id => card({ orgs: [...facts().orgs, unchecked] }, id).notes.at(-1))).toEqual(all.map(() => '1 org not checked yet'));
  });

  it('says on every card when a CF is missing, and names the CF of an org when there are several', () => {
    const cards = orgStatistics(facts({ partial: true })).flatMap(g => g.cards);
    expect(cards.every(c => c.notes.includes('Of the Cloud Foundry endpoints that could be read'))).toBe(true);
    expect(card({}, 'top-orgs').lines[0].cf).toBeUndefined();
    expect(card({ foundations: [A, B] }, 'top-orgs').lines[0].cf).toBe(A.name);
  });
});
