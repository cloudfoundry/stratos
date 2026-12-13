import { describe, expect, it } from 'vitest';
import { foundation } from '../testing/fake-host';
import { uniqueFoundations } from './host';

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
