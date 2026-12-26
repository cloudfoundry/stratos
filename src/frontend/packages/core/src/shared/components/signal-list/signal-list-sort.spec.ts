import { describe, it, expect } from 'vitest';

import type { SignalListColumn } from './signal-list.component';
import { sortSignalListRows } from './signal-list-sort';

interface Finding {
  id: string;
  app: string;
  severity: string;
  pkg: string;
  count?: number;
}

const RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

const columns: SignalListColumn<Finding>[] = [
  { key: 'app', header: 'App', sortField: 'app', render: r => r.app },
  // A function sortField gives a rank, so severity sorts by weight, not name.
  { key: 'severity', header: 'Severity', sortField: r => RANK[r.severity], render: r => r.severity },
  { key: 'pkg', header: 'Package', sortField: 'pkg', render: r => r.pkg },
  { key: 'count', header: 'Count', sortField: 'count', render: r => String(r.count ?? '') },
];

const rows: Finding[] = [
  { id: '1', app: 'web', severity: 'LOW', pkg: 'zlib' },
  { id: '2', app: 'api', severity: 'CRITICAL', pkg: 'openssl' },
  { id: '3', app: 'web', severity: 'CRITICAL', pkg: 'curl' },
  { id: '4', app: 'api', severity: 'LOW', pkg: 'bash' },
  { id: '5', app: 'web', severity: 'CRITICAL', pkg: 'bash' },
  { id: '6', app: 'api', severity: 'CRITICAL', pkg: 'curl' },
];

const ids = (list: Finding[]) => list.map(r => r.id);

describe('sortSignalListRows', () => {
  it('sorts by one level as before when there are no further levels', () => {
    expect(ids(sortSignalListRows(rows, columns, { field: 'app', direction: 'asc' }))).toEqual(['2', '4', '6', '1', '3', '5']);
    expect(ids(sortSignalListRows(rows, columns, { field: 'app', direction: 'asc', then: [] }))).toEqual(['2', '4', '6', '1', '3', '5']);
  });

  it('uses a function sortField as the value, so a rank sorts severity', () => {
    // Ascending rank puts CRITICAL (0) first; ties keep input order.
    expect(ids(sortSignalListRows(rows, columns, { field: 'severity', direction: 'asc' }))).toEqual(['2', '3', '5', '6', '1', '4']);
    expect(ids(sortSignalListRows(rows, columns, { field: 'severity', direction: 'desc' }))).toEqual(['1', '4', '2', '3', '5', '6']);
  });

  it('breaks ties of the first level by the second', () => {
    const sorted = sortSignalListRows(rows, columns, {
      field: 'severity', direction: 'asc',
      then: [{ field: 'app', direction: 'desc' }],
    });
    expect(ids(sorted)).toEqual(['3', '5', '2', '6', '1', '4']);
  });

  it('breaks ties of the second level by the third', () => {
    const sorted = sortSignalListRows(rows, columns, {
      field: 'severity', direction: 'asc',
      then: [{ field: 'app', direction: 'asc' }, { field: 'pkg', direction: 'asc' }],
    });
    expect(ids(sorted)).toEqual(['6', '2', '5', '3', '4', '1']);
  });

  it('keeps input order for rows equal on every level (stable)', () => {
    const same = [
      { id: 'a', app: 'web', severity: 'LOW', pkg: 'x' },
      { id: 'b', app: 'web', severity: 'LOW', pkg: 'x' },
      { id: 'c', app: 'web', severity: 'LOW', pkg: 'x' },
    ];
    const sort = { field: 'app', direction: 'desc' as const, then: [{ field: 'severity', direction: 'desc' as const }] };
    expect(ids(sortSignalListRows(same, columns, sort))).toEqual(['a', 'b', 'c']);
    expect(ids(sortSignalListRows([...same].reverse(), columns, sort))).toEqual(['c', 'b', 'a']);
  });

  it('applies the case setting and natural order to text', () => {
    const named = [
      { id: '1', app: 'app-10', severity: 'LOW', pkg: 'b' },
      { id: '2', app: 'App-2', severity: 'LOW', pkg: 'a' },
      { id: '3', app: 'app-2', severity: 'LOW', pkg: 'c' },
    ];
    const byAppThenPkg = (pkg: 'asc' | 'desc', caseSensitive?: boolean) => ids(sortSignalListRows(named, columns, {
      field: 'app', direction: 'asc', caseSensitive, then: [{ field: 'pkg', direction: pkg }],
    }));
    // Case-insensitive: "App-2" and "app-2" tie, so Package decides; app-10
    // comes after both (natural order).
    expect(byAppThenPkg('asc')).toEqual(['2', '3', '1']);
    expect(byAppThenPkg('desc')).toEqual(['3', '2', '1']);
    // Match Case on: the two differ by case, so Package never decides.
    expect(byAppThenPkg('asc', true)).toEqual(byAppThenPkg('desc', true));
  });

  it('puts missing values last and compares numbers as numbers', () => {
    const counted = [
      { id: '1', app: 'a', severity: 'LOW', pkg: 'p', count: 10 },
      { id: '2', app: 'a', severity: 'LOW', pkg: 'p' },
      { id: '3', app: 'a', severity: 'LOW', pkg: 'p', count: 9 },
    ];
    expect(ids(sortSignalListRows(counted, columns, { field: 'count', direction: 'asc' }))).toEqual(['3', '1', '2']);
    expect(ids(sortSignalListRows(counted, columns, { field: 'count', direction: 'desc' }))).toEqual(['1', '3', '2']);
  });

  it('goes to the next level when two ranks are both infinite or not a number', () => {
    const ranked = (count: number) => [
      { id: '1', app: 'web', severity: 'LOW', pkg: 'p', count },
      { id: '2', app: 'api', severity: 'LOW', pkg: 'p', count },
      { id: '3', app: 'api', severity: 'LOW', pkg: 'p', count: 1 },
    ];
    const sort = (direction: 'asc' | 'desc') => ({ field: 'count', direction, then: [{ field: 'app', direction: 'asc' as const }] });
    expect(ids(sortSignalListRows(ranked(Infinity), columns, sort('asc')))).toEqual(['3', '2', '1']);
    expect(ids(sortSignalListRows(ranked(Infinity), columns, sort('desc')))).toEqual(['2', '1', '3']);
    expect(ids(sortSignalListRows(ranked(-Infinity), columns, sort('asc')))).toEqual(['2', '1', '3']);
    // Not a number is a missing value: last either way.
    expect(ids(sortSignalListRows(ranked(NaN), columns, sort('asc')))).toEqual(['3', '2', '1']);
    expect(ids(sortSignalListRows(ranked(NaN), columns, sort('desc')))).toEqual(['3', '2', '1']);
  });

  it('reads the row property when no column has the field', () => {
    const sorted = sortSignalListRows(rows, columns, { field: 'id', direction: 'desc' });
    expect(ids(sorted)).toEqual(['6', '5', '4', '3', '2', '1']);
  });

  describe('the sort of a column', () => {
    const sorts: SignalListColumn<Finding>[] = [
      { key: 'app', header: 'App', sortField: 'app', render: r => r.app, sorts: ['natural', 'alphanumeric'] },
      { key: 'pkg', header: 'Fixed in', sortField: r => r.pkg || null, render: r => r.pkg, sorts: ['semver', 'natural'] },
    ];
    const finding = (id: string, app: string, pkg = ''): Finding => ({ id, app, severity: 'LOW', pkg });
    const apps = [finding('1', 'app-10'), finding('2', 'app-2'), finding('3', 'App-2')];
    const fixes = [finding('none', ''), finding('word', '', 'unknown'), finding('new', '', '1.26.0'), finding('rc', '', '1.26.0-rc.3'),
      finding('two', '', '1.27.1, 1.3.9')];
    const by = (list: Finding[], field: string, how?: Parameters<typeof sortSignalListRows>[3], direction: 'asc' | 'desc' = 'asc') =>
      ids(sortSignalListRows(list, sorts, { field, direction, then: [{ field: 'id', direction: 'asc' }] }, how));

    it('is its first one until another is chosen', () => {
      expect(by(apps, 'app')).toEqual(['2', '3', '1']);
      expect(by(apps, 'app', { app: { kind: 'alphanumeric' } })).toEqual(['1', '2', '3']);
      expect(by(fixes, 'pkg', { pkg: { kind: 'natural' } })).toEqual(['new', 'rc', 'two', 'word', 'none']);
    });

    it('stays the first one when the kept choice is none of its own', () => {
      expect(by(apps, 'app', { app: { kind: 'semver' } })).toEqual(['2', '3', '1']);
    });

    it('matches case by column, whatever the list says', () => {
      const listWide = (how?: Parameters<typeof sortSignalListRows>[3]) =>
        ids(sortSignalListRows([...apps].reverse(), sorts, { field: 'app', direction: 'asc', caseSensitive: true }, how));
      expect(listWide()).toEqual(['2', '1', '3']);
      expect(listWide({})).toEqual(['3', '2', '1']);
      expect(listWide({ app: { caseSensitive: true } })).toEqual(['2', '1', '3']);
    });

    it('as versions goes by the lowest, with other texts and then no value last in both directions', () => {
      expect(by(fixes, 'pkg')).toEqual(['two', 'rc', 'new', 'word', 'none']);
      expect(by(fixes, 'pkg', {}, 'desc')).toEqual(['new', 'rc', 'two', 'word', 'none']);
    });
  });

  it('does not change the input array', () => {
    const input = [...rows];
    sortSignalListRows(input, columns, { field: 'app', direction: 'desc' });
    expect(input).toEqual(rows);
  });
});
