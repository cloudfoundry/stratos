import { describe, expect, it } from 'vitest';

import { affectedOf, appsNow, appsOf, shortened, vulnsBySeverity, withoutLine } from './wording';

const org = (runStates: Record<string, number>, total = Object.values(runStates).reduce((n, x) => n + x, 0), checked = true) =>
  appsNow({ apps: { total, affected: 0 }, runStates, checked });

describe('appsNow', () => {
  it.each<[string, string]>([
    [org({}), 'No apps'],
    [org({ running: 7 }), '7 running'],
    [org({ stopped: 1, failed: 1, running: 9, no_instances: 1, deploying: 1 }), '9 running, 1 deploying, 1 failed to start, 1 scaled to none, 1 stopped'],
    [org({ starting: 2, stopped: 3 }), 'No apps running: 2 starting, 3 stopped'],
    [org({ no_droplet: 1 }), 'No apps running: 1 without a droplet'],
    // A deploying app mostly runs its version before, and an unknown one may.
    [org({ deploying: 1, stopped: 1 }), '1 deploying, 1 stopped'],
    [org({ unknown: 2, stopped: 1 }), '1 stopped, 2 unknown'],
    [org({ napping: 2, unknown: 1, stopped: 1 }), '1 stopped, 3 unknown'],
    [org({ unknown: 4 }, 4, false), 'Not checked yet'],
    [org({}, 0, false), 'Not checked yet'],
  ])('%s', (text, expected) => expect(text).toBe(expected));
});

describe('vulnsBySeverity', () => {
  const of = (vulns: string[], unscanned: number, unread: number) => vulnsBySeverity({ vulns, bySeverity: vulns.length > 0 ? { HIGH: vulns.length } : {}, unscanned, unread });

  it.each<[string, string]>([
    [of([], 0, 0), 'none'],
    [of([], 1, 2), 'none found, 1 app not scanned, 2 droplets with a program that could not be read'],
    [of(['CVE-1'], 1, 0), 'HIGH 1'],
    // Nothing else says in which org such a program is.
    [of(['CVE-1'], 0, 1), 'HIGH 1, 1 droplet with a program that could not be read'],
  ])('%s', (text, expected) => expect(text.replace(/\u00a0/g, ' ')).toBe(expected));
});

describe('appsOf', () => {
  it.each<[string, string]>([
    [appsOf({ apps: 2, appNames: ['cart', 'shop'] }), 'cart, shop'],
    // Apps in different spaces can have the same name.
    [appsOf({ apps: 4, appNames: ['cart', 'shop', 'shop', 'shop'] }), 'cart, shop (3 apps)'],
    [appsOf({ apps: 6 }), '6 apps'],
    [appsOf({}), 'not known'],
  ])('%s', (text, expected) => expect(text.replace(/\u00a0/g, ' ')).toBe(expected));
});

describe('shortened', () => {
  it.each<[string[], string]>([
    [[], ''],
    [['a'], 'a'],
    [['a', 'b', 'c'], 'a, b, c'],
    [['a', 'b', 'c', 'd'], 'a, b, c +1 more'],
    [['a', 'b', 'c', 'd', 'e'], 'a, b, c +2 more'],
  ])('%j', (names, expected) => expect(shortened(names, 3)).toBe(expected));
});

describe('withoutLine', () => {
  it.each<[number, boolean, string]>([
    [1, false, '1\u00a0org has no vulnerability of these severities'],
    [59, false, '59\u00a0orgs have no vulnerability of these severities'],
    [1, true, 'All orgs, with the 1 that has no vulnerability of these severities'],
    [59, true, 'All orgs, with the 59 that have no vulnerability of these severities'],
  ])('%i, shown: %s', (orgs, shown, expected) => expect(withoutLine(orgs, shown)).toBe(expected));
});

describe('affectedOf', () => {
  it('has a dash for none at all, and 0 for none affected', () => {
    expect([affectedOf({ total: 0, affected: 0 }), affectedOf({ total: 3, affected: 0 })]).toEqual(['–', '0 of 3']);
  });
});
