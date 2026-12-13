import { describe, expect, it } from 'vitest';
import { foundation } from '../testing/fake-host';
import { buildQuery, queriesFor, type Filters } from './query';

const a = foundation('a');
const b = foundation('b');

function filters(over: Partial<Filters> = {}): Filters {
  return { foundations: [], orgs: [], spaces: [], apps: [], severities: [], droplets: 'running', vulnIds: [], ...over };
}

describe('buildQuery', () => {
  it('excludes a foundation outside the CF filter', () => {
    const f = filters({ foundations: ['a'] });
    expect(buildQuery(f, b)).toBeNull();
    expect(buildQuery(f, a)).toEqual({ cf: a.apiUrl, scope: 'visible', droplets: 'running' });
  });

  it('keeps only selectors tagged with the foundation', () => {
    const f = filters({
      orgs: [{ foundation: 'a', value: 'org-a' }, { foundation: 'b', value: 'org-b' }],
      spaces: [{ foundation: 'b', value: 'space-b' }, { foundation: 'a', value: 'space-a' }],
      apps: [{ foundation: 'a', value: 'app-a1' }, { foundation: 'a', value: 'app-a2' }, { foundation: 'b', value: 'app-b' }],
    });
    expect(buildQuery(f, a)?.selectors).toEqual([
      { org: 'org-a' },
      { space: 'space-a' },
      { app: 'app-a1' },
      { app: 'app-a2' },
    ]);
    expect(buildQuery(f, b)?.selectors).toEqual([{ org: 'org-b' }, { space: 'space-b' }, { app: 'app-b' }]);
  });

  it('sends severities, droplets and vuln ids unchanged', () => {
    const f = filters({ severities: ['CRITICAL', 'LOW'], droplets: 'deployable', vulnIds: ['CVE-2024-3094', 'GHSA-xxxx-yyyy-zzzz'] });
    expect(buildQuery(f, a)).toStrictEqual({
      cf: a.apiUrl,
      scope: 'visible',
      droplets: 'deployable',
      severities: ['CRITICAL', 'LOW'],
      vuln_ids: ['CVE-2024-3094', 'GHSA-xxxx-yyyy-zzzz'],
    });
  });

  it('empty filters give {cf, scope: "visible", droplets: "running"}', () => {
    expect(buildQuery(filters(), a)).toStrictEqual({ cf: a.apiUrl, scope: 'visible', droplets: 'running' });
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
    const f = filters({ foundations: ['a2'] });
    expect(queriesFor(f, [a, aTwin, b])).toEqual([{ foundation: aTwin, body: buildQuery(f, aTwin) }]);
  });
});
