import { describe, expect, it } from 'vitest';
import { foundation } from '../testing/fake-host';
import { EVERY, SEVERITIES, buildQuery, queriesFor, type Filters } from './query';

const a = foundation('a');
const b = foundation('b');
const only = <T>(...values: T[]) => ({ but: false, values });
const allBut = <T>(...values: T[]) => ({ but: true, values });
const inA = (value: string) => ({ foundation: 'a', value });
const inB = (value: string) => ({ foundation: 'b', value });

function filters(over: Partial<Filters> = {}): Filters {
  return { foundations: EVERY, orgs: EVERY, spaces: EVERY, apps: EVERY, severities: [...SEVERITIES], droplets: ['running'], vulnIds: [], ...over };
}

describe('buildQuery', () => {
  it('leaves out a foundation that is not chosen', () => {
    expect(buildQuery(filters({ foundations: only('a') }), b)).toBeNull();
    expect(buildQuery(filters({ foundations: only('a') }), a)).toEqual({ cf: a.apiUrl, scope: 'visible', droplets: ['running'] });
    expect(buildQuery(filters({ foundations: allBut('a') }), a)).toBeNull();
    expect(buildQuery(filters({ foundations: allBut('a') }), b)).not.toBeNull();
    expect(queriesFor(filters({ foundations: only() }), [a, b])).toEqual([]);
  });

  it('asks a foundation for its own chosen places, and leaves out one without any', () => {
    const f = filters({ orgs: only(inA('o1'), inA('o2')) });
    expect(buildQuery(f, a)?.selectors).toEqual([{ org: 'o1' }, { org: 'o2' }]);
    expect(buildQuery(f, b)).toBeNull();
    expect(buildQuery(filters({ orgs: only(inA('o1'), inB('o9')) }), b)?.selectors).toEqual([{ org: 'o9' }]);
  });

  // The scanner takes a row that matches any selector, so an org beside a
  // space in it would give the whole org.
  it('names the deepest places chosen only', () => {
    const f = filters({ orgs: only(inA('o1')), spaces: only(inA('s1'), inA('s2')) });
    expect(buildQuery(f, a)?.selectors).toEqual([{ space: 's1' }, { space: 's2' }]);
    expect(buildQuery({ ...f, apps: only(inA('p1')) }, a)?.selectors).toEqual([{ app: 'p1' }]);
  });

  it('names what is left out, not the rest', () => {
    const f = filters({ orgs: allBut(inA('o1'), inB('o9')), apps: allBut(inA('p1')) });
    expect(buildQuery(f, a)).toEqual({ cf: a.apiUrl, scope: 'visible', droplets: ['running'], exclude: [{ org: 'o1' }, { app: 'p1' }] });
    expect(buildQuery(f, b)?.exclude).toEqual([{ org: 'o9' }]);
    const inOrg = buildQuery(filters({ orgs: only(inA('o2')), spaces: allBut(inA('s3')) }), a);
    expect([inOrg?.selectors, inOrg?.exclude]).toEqual([[{ org: 'o2' }], [{ space: 's3' }]]);
  });

  it('sends severities, droplets and vuln ids unchanged', () => {
    const f = filters({ severities: ['CRITICAL', 'LOW'], droplets: ['deployable', 'failed'], vulnIds: ['CVE-2024-3094', 'GHSA-xxxx-yyyy-zzzz'] });
    expect(buildQuery(f, a)).toStrictEqual({
      cf: a.apiUrl,
      scope: 'visible',
      droplets: ['deployable', 'failed'],
      severities: ['CRITICAL', 'LOW'],
      vuln_ids: ['CVE-2024-3094', 'GHSA-xxxx-yyyy-zzzz'],
    });
  });

  // The scanner reads a query without droplet groups as the running ones.
  it('asks nothing when no group of droplets is chosen', () => {
    expect(buildQuery(filters({ droplets: [] }), a)).toBeNull();
  });

  it('sends severities only when some are left out', () => {
    expect(buildQuery(filters(), a)).not.toHaveProperty('severities');
    const some = SEVERITIES.filter(s => s !== 'UNKNOWN');
    expect(buildQuery(filters({ severities: some }), a)?.severities).toEqual(some);
  });

  // A query without severities asks for all of them, so none chosen must
  // not become one.
  it('asks nothing when no severity is chosen', () => {
    expect(buildQuery(filters({ severities: [] }), a)).toBeNull();
    expect(queriesFor(filters({ severities: [] }), [a, b])).toEqual([]);
  });

  it('empty filters give {cf, scope: "visible", droplets: ["running"]}', () => {
    expect(buildQuery(filters(), a)).toStrictEqual({ cf: a.apiUrl, scope: 'visible', droplets: ['running'] });
  });
});

describe('queriesFor', () => {
  const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };

  it('asks each CF once, through its first endpoint', () => {
    expect(queriesFor(filters(), [a, aTwin, b])).toEqual([
      { foundation: a, body: buildQuery(filters(), a) },
      { foundation: b, body: buildQuery(filters(), b) },
    ]);
  });

  it('a CF filter naming the second endpoint still asks that CF', () => {
    const f = filters({ foundations: only('a2') });
    expect(queriesFor(f, [a, aTwin, b])).toEqual([{ foundation: aTwin, body: buildQuery(f, aTwin) }]);
  });

  it('leaving out one endpoint of a CF leaves out that CF', () => {
    expect(queriesFor(filters({ foundations: allBut('a') }), [a, aTwin, b]).map(q => q.foundation)).toEqual([b]);
  });
});
