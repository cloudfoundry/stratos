import { describe, expect, it } from 'vitest';

import { Filters, SEVERITIES } from '@stratosui/vulnscan-core';

import { foundation } from '../../../../vulnscan-core/testing/fake-host';
import { NO_FILTERS, canonical, filterParams, pickPlace, readFilters, readView } from './filters';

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

const reader = (query: string) => {
  const params = new URLSearchParams(query);
  return (key: string) => params.getAll(key);
};

describe('vulnerabilities filters', () => {
  it('reads every filter from the query', () => {
    expect(readFilters(reader('cf=a&org=a:o1&space=a:s1&app=b:p1&severity=LOW&severity=CRITICAL&droplets=deployable'))).toEqual({
      foundations: ['a'],
      orgs: [{ foundation: 'a', value: 'o1' }],
      spaces: [{ foundation: 'a', value: 's1' }],
      apps: [{ foundation: 'b', value: 'p1' }],
      severities: ['CRITICAL', 'LOW'],
      droplets: 'deployable',
      vulnIds: [],
    });
  });

  it('drops values it cannot read', () => {
    expect(readFilters(reader('org=o1&org=a:&severity=high&droplets=both'))).toEqual(NO_FILTERS);
    expect(readView(reader('view=nope'))).toBe('app');
    expect(readView(reader('view=buildpack'))).toBe('buildpack');
  });

  it('writes the query it reads', () => {
    const f: Filters = {
      ...NO_FILTERS,
      foundations: ['a'],
      orgs: [{ foundation: 'a', value: 'o1' }],
      severities: ['HIGH'],
      droplets: 'deployable',
    };
    expect(roundTrip(f)).toEqual(f);
    expect(filterParams(NO_FILTERS)).toEqual({ cf: null, org: null, space: null, app: null, severity: null, droplets: null });
  });

  it('shows every severity and the running droplets by default', () => {
    const f = readFilters(reader(''));
    expect(f).toEqual(NO_FILTERS);
    expect(f.severities).toEqual([...SEVERITIES]);
    expect(f.droplets).toBe('running');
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

  it('reads and writes both kinds of droplet as "all"', () => {
    const f = readFilters(reader('droplets=all'));
    expect(f.droplets).toBe('all');
    expect(roundTrip(f)).toEqual(f);
    // An unknown value counts for nothing.
    expect(readFilters(reader('droplets=both&droplets=deployable')).droplets).toBe('deployable');
  });

  it('a pick adds its CF to the CF filter', () => {
    const f = pickPlace(NO_FILTERS, 'orgs', { foundation: 'a', value: 'o1' });
    expect(f.foundations).toEqual(['a']);
    expect(pickPlace({ ...NO_FILTERS, foundations: ['b'] }, 'apps', { foundation: 'a', value: 'p1' }).foundations).toEqual(['b', 'a']);
    // Picking the same place twice keeps one.
    expect(pickPlace(f, 'orgs', { foundation: 'a', value: 'o1' }).orgs).toHaveLength(1);
  });

  // The core ORs the selectors, so an org beside a space inside it would
  // show the whole org: the narrower pick takes the wider one's place.
  it('a narrower pick replaces the place it lies in', () => {
    const f = { ...NO_FILTERS, foundations: ['a'], orgs: [{ foundation: 'a', value: 'o1' }, { foundation: 'a', value: 'o2' }] };
    const narrowed = pickPlace(f, 'spaces', { foundation: 'a', value: 's1' }, { kind: 'orgs', value: 'o1' });
    expect(narrowed.orgs).toEqual([{ foundation: 'a', value: 'o2' }]);
    expect(narrowed.spaces).toEqual([{ foundation: 'a', value: 's1' }]);
  });

  it('names each CF by the endpoint the core keeps', () => {
    const fs = [foundation('a'), { ...foundation('a'), id: 'a2' }, foundation('b')];
    const f = canonical({ ...NO_FILTERS, foundations: ['a2', 'a', 'gone'], orgs: [{ foundation: 'a2', value: 'o1' }] }, fs);
    expect(f.foundations).toEqual(['a', 'gone']);
    expect(f.orgs).toEqual([{ foundation: 'a', value: 'o1' }]);
  });

  // With no CF named the core asks them all, and a place narrows only its own.
  it('names the CF of each place a link gives without it', () => {
    const fs = [foundation('a'), { ...foundation('a'), id: 'a2' }, foundation('b'), foundation('c')];
    expect(canonical(readFilters(reader('org=a2:o1&app=b:p1&space=gone:s1')), fs).foundations).toEqual(['a', 'gone', 'b']);
    expect(canonical(readFilters(reader('cf=b&cf=c&org=a:o1')), fs).foundations).toEqual(['b', 'c', 'a']);
    expect(canonical(NO_FILTERS, fs).foundations).toEqual([]);
  });
});
