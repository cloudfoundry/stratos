import { describe, expect, it } from 'vitest';

import { Version, compareVersions, lowestFirst, lowestVersion } from './version-sort';

const sorted = (...versions: string[]) => {
  const parsed = versions.map(v => [v, lowestVersion(v)] as [string, Version]);
  return parsed.sort((a, b) => compareVersions(a[1], b[1])).map(([v]) => v);
};
const same = (a: string, b: string) => expect(compareVersions(lowestVersion(a)!, lowestVersion(b)!)).toBe(0);

describe('compareVersions', () => {
  it('goes number by number, whatever their count', () => {
    expect(sorted('1.10', '1.9.9', '1.2.3.4', '1.2.3', '2')).toEqual(['1.2.3', '1.2.3.4', '1.9.9', '1.10', '2']);
    same('1.2', '1.2.0');
  });

  it('puts a pre-release before its release, and pre-releases in natural order', () => {
    expect(sorted('1.26.0', '1.26.0-rc.10', '1.26.0-rc.3', '1.25.9')).toEqual(['1.25.9', '1.26.0-rc.3', '1.26.0-rc.10', '1.26.0']);
    expect(sorted('9.0.0', '9.0.0.M2', '2.0', '2.0rc1', '2.0b2')).toEqual(['2.0b2', '2.0rc1', '2.0', '9.0.0.M2', '9.0.0']);
  });

  it('puts a letter or word that names no pre-release after the release', () => {
    expect(sorted('1.1.1k', '1.1.1', '1.1.1b.post2', '5.3.0.Final', '5.3.0')).toEqual(['1.1.1', '1.1.1b.post2', '1.1.1k', '5.3.0', '5.3.0.Final']);
  });

  it('compares the epoch of a system package first', () => {
    expect(sorted('1:1.2', '2.40', '1:0.9')).toEqual(['2.40', '1:0.9', '1:1.2']);
  });

  it('ignores a leading v or range sign, and what follows a plus', () => {
    same('v1.2.3', '1.2.3');
    same('~> 1.2.3', '>=1.2.3');
    same('2.0.0+incompatible', '2.0.0');
  });
});

describe('lowestVersion', () => {
  it('takes the lowest of several, and no upper limit', () => {
    const lowest = (list: string) => compareVersions(lowestVersion(list)!, lowestVersion('1.25.9')!);
    expect(lowest('1.26.2, 1.25.9')).toBe(0);
    expect(lowest('< 1.0, >= 1.25.9')).toBe(0);
  });

  it('has none for a text that is no version', () => {
    expect(lowestVersion('')).toBeNull();
    expect(lowestVersion('unknown')).toBeNull();
    expect(lowestVersion('< 2')).toBeNull();
  });
});

describe('lowestFirst', () => {
  it('orders a list of plain versions', () => {
    expect(lowestFirst('1.26.2, 1.25.10,1.25.9')).toBe('1.25.9, 1.25.10, 1.26.2');
    expect(lowestFirst('4.17.19')).toBe('4.17.19');
  });

  it('leaves ranges, and texts that are no versions, as they came', () => {
    for (const text of ['~> 2.1.4, >= 1.2.3', '>= 3, < 4', '2.0, unknown, 1.0', '']) {
      expect(lowestFirst(text)).toBe(text);
    }
  });
});
