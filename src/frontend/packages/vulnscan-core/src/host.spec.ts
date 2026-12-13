import { describe, expect, expectTypeOf, it } from 'vitest';
import { FakeHost, foundation } from '../testing/fake-host';
import { uniqueFoundations, type FoundationId, type VulnscanHost } from './host';

const a = foundation('a');
const b = foundation('b');
const c = foundation('c');

describe('uniqueFoundations', () => {
  it('keeps the first endpoint of each CF, in the order the CFs come', () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    expect(uniqueFoundations([a, b, aTwin, c])).toEqual([a, b, c]);
  });

  it('a served endpoint wins over a refused one at the same CF', () => {
    const refused = { ...a, scanner: 'refused' as const };
    const served = { ...foundation('a2'), apiUrl: a.apiUrl };
    expect(uniqueFoundations([refused, b, served])).toEqual([served, b]);
  });
});

describe('links', () => {
  it('a space link takes the org, as the space route needs it', () => {
    expectTypeOf<VulnscanHost['links']['space']>().parameters.toEqualTypeOf<[FoundationId, string, string]>();
    expect(new FakeHost(() => null).links.space('a', 'org-1', 'space-1')).toBe('/fake/a/orgs/org-1/spaces/space-1');
  });
});
