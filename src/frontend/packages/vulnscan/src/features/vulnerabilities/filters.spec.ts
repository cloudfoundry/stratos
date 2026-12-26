import { describe, expect, it } from 'vitest';

import { EVERY, Filters, NONE, SEVERITIES } from '@stratosui/vulnscan-core';

import { foundation } from '../../../../vulnscan-core/testing/fake-host';
import { NO_FILTERS, canonical, filterParams, namedFoundations, prune, readFilters, readView, toggle } from './filters';

/** The filters a written query reads back as. */
const roundTrip = (f: Filters) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filterParams(f))) {
    for (const v of value === null ? [] : [value].flat()) {
      query.append(key, String(v));
    }
  }
  return readFilters(key => query.getAll(key));
};

const only = <T>(...values: T[]) => ({ but: false, values });
const allBut = <T>(...values: T[]) => ({ but: true, values });
const inA = (value: string) => ({ foundation: 'a', value });

const reader = (query: string) => {
  const params = new URLSearchParams(query);
  return (key: string) => params.getAll(key);
};

describe('vulnerabilities filters', () => {
  it('reads every filter from the query', () => {
    expect(readFilters(reader('cf=a&org=a:o1&without_space=a:s1&app=b:p1&severity=LOW&severity=CRITICAL&droplets=failed&droplets=deployable'))).toEqual({
      foundations: only('a'),
      orgs: only(inA('o1')),
      spaces: allBut(inA('s1')),
      apps: only({ foundation: 'b', value: 'p1' }),
      severities: ['CRITICAL', 'LOW'],
      droplets: ['deployable', 'failed'],
      vulnIds: [],
    });
  });

  it('drops values it cannot read', () => {
    expect(readFilters(reader('org=o1&org=a:&without_org=o2&severity=high&droplets=both'))).toEqual(NO_FILTERS);
    expect(readView(reader('view=nope'))).toBe('app');
    expect(readView(reader('view=buildpack'))).toBe('buildpack');
  });

  it('writes the query it reads', () => {
    const f: Filters = {
      ...NO_FILTERS,
      foundations: allBut('b'),
      orgs: only(inA('o1'), inA('o2')),
      spaces: allBut(inA('s1')),
      apps: NONE,
      severities: ['HIGH'],
      droplets: ['running', 'failed'],
    };
    expect(roundTrip(f)).toEqual(f);
    expect(roundTrip({ ...NO_FILTERS, foundations: NONE })).toEqual({ ...NO_FILTERS, foundations: NONE });
    expect(Object.values(filterParams(NO_FILTERS)).every(v => v === null)).toBe(true);
  });

  it('shows every severity and the running droplets by default', () => {
    const f = readFilters(reader(''));
    expect(f).toEqual(NO_FILTERS);
    expect(f.severities).toEqual([...SEVERITIES]);
    expect(f.droplets).toEqual(['running']);
  });

  it('writes all six severities as no parameter', () => {
    const query = SEVERITIES.map(s => `severity=${s}`).join('&');
    expect(filterParams(readFilters(reader(query)))['severity']).toBeNull();
  });

  it('keeps "no severity" in the query', () => {
    const none = readFilters(reader('severity=none'));
    expect(none.severities).toEqual([]);
    expect(filterParams(none)['severity']).toBe('none');
    expect(roundTrip(none)).toEqual(none);
    // A severity named beside it counts; an unknown value does not.
    expect(readFilters(reader('severity=none&severity=LOW')).severities).toEqual(['LOW']);
    expect(readFilters(reader('severity=none&severity=low')).severities).toEqual([]);
  });

  it('keeps "no droplets" in the query', () => {
    const none = readFilters(reader('droplets=none'));
    expect(none.droplets).toEqual([]);
    expect(roundTrip(none)).toEqual(none);
    // An unknown value counts for nothing.
    expect(readFilters(reader('droplets=both&droplets=deployable')).droplets).toEqual(['deployable']);
  });

  it('a box checks and unchecks its value, whichever way the choice is kept', () => {
    const listed = ['a', 'b', 'c'];
    expect(toggle(EVERY, 'a', listed)).toEqual(allBut('a'));
    expect(toggle(allBut('a'), 'b', listed)).toEqual(allBut('a', 'b'));
    expect(toggle(allBut('a', 'b'), 'a', listed)).toEqual(allBut('b'));
    expect(toggle(NONE, 'a', listed)).toEqual(only('a'));
    expect(toggle(only('a', 'b'), 'a', listed)).toEqual(only('b'));
  });

  it('all boxes checked one by one are all, and none left is none', () => {
    const listed = ['a', 'b'];
    expect(toggle(only('a'), 'b', listed)).toEqual(EVERY);
    expect(toggle(allBut('a'), 'a', listed)).toEqual(EVERY);
    expect(toggle(allBut('a'), 'b', listed)).toEqual(NONE);
    expect(toggle(only('a'), 'a', listed)).toEqual(NONE);
    // Not while the list is still being read: there may be more.
    expect(toggle(only('a'), 'b', undefined)).toEqual(only('a', 'b'));
  });

  describe('a place no longer chosen', () => {
    const spaceOrg: Record<string, string> = { s1: 'o1', s2: 'o2' };
    const appSpace: Record<string, string> = { p1: 's1', p2: 's2' };
    const pruned = (over: Partial<Filters>) =>
      prune({ ...NO_FILTERS, ...over }, (kind, p) => (kind === 'spaces' ? spaceOrg : appSpace)[p.value]);

    it('takes the places in it along', () => {
      const f = pruned({ orgs: allBut(inA('o1')), spaces: only(inA('s1'), inA('s2')), apps: allBut(inA('p1'), inA('p2')) });
      expect(f.spaces).toEqual(only(inA('s2')));
      expect(f.apps).toEqual(allBut(inA('p2')));
      expect(pruned({ spaces: only(inA('s2')), apps: only(inA('p1'), inA('p2')) }).apps).toEqual(only(inA('p2')));
    });

    it('leaves the field under it at all, not at none', () => {
      expect(pruned({ orgs: only(inA('o2')), spaces: only(inA('s1')) }).spaces).toEqual(EVERY);
      expect(pruned({ foundations: only('b'), orgs: only(inA('o1')) }).orgs).toEqual(EVERY);
      expect(pruned({ orgs: only(inA('o2')), spaces: NONE }).spaces).toEqual(NONE);
    });

    it('keeps a place that is not listed', () => {
      expect(pruned({ orgs: only(inA('o2')), spaces: only(inA('s9')) }).spaces).toEqual(only(inA('s9')));
    });
  });

  it('names each CF by the endpoint the core keeps', () => {
    const fs = [foundation('a'), { ...foundation('a'), id: 'a2' }, foundation('b')];
    const f = canonical({ ...NO_FILTERS, foundations: only('a2', 'a', 'gone'), orgs: only({ foundation: 'a2', value: 'o1' }) }, fs);
    expect(f.foundations).toEqual(only('a', 'gone'));
    expect(f.orgs).toEqual(only(inA('o1')));
    expect(canonical(readFilters(reader('without_cf=a2')), fs).foundations).toEqual(allBut('a'));
  });

  it('drops the places a link names in a CF it does not choose', () => {
    expect(canonical(readFilters(reader('cf=b&cf=c&org=a:o1')), [foundation('a'), foundation('b')]).orgs).toEqual(EVERY);
  });

  it('knows the CFs a link names, also by a place in them', () => {
    expect(namedFoundations(readFilters(reader('cf=a&cf=gone&org=a:o1')))).toEqual(['a', 'gone']);
    expect(namedFoundations(readFilters(reader('org=gone:o1&without_app=b:p1')))).toEqual(['gone']);
    expect(namedFoundations(readFilters(reader('without_cf=a')))).toEqual([]);
  });
});
