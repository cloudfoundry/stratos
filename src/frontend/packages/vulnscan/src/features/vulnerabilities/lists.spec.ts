import { Signal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RowListConfig, counted, pageSizes, rowList, severityCounts } from './lists';

describe('pageSizes', () => {
  it.each([
    [0, [10, -1]],
    [10, [10, -1]],
    [11, [10, -1]],
    [26, [10, 25, -1]],
    [100, [10, 25, 50, -1]],
    [101, [10, 25, 50, 100, -1]],
    [1000, [10, 25, 50, 100, -1]],
    [1001, [10, 25, 50, 100]],
  ])('for %i rows', (count, sizes) => {
    expect(pageSizes(count, true)).toEqual(sizes);
  });

  it('has no All for a list that holds only the first rows', () => {
    expect(pageSizes(1000, false)).toEqual([10, 25, 50, 100]);
  });
});

// In a narrow column a text breaks between two of them, never within one.
describe('a count and what it is of', () => {
  it('stay together', () => {
    expect(severityCounts({ HIGH: 480, CRITICAL: 48 })).toBe('CRITICAL\u00a048, HIGH\u00a0480');
    expect([counted(1, 'app'), counted(17, 'app')]).toEqual(['1\u00a0app', '17\u00a0apps']);
  });
});

// Every CF asked answered.
const answered = { asked: signal(1), failed: signal([]), reload: () => {} };
const coverage = { missing: signal([]), changed: { emit: () => {} }, retried: { emit: () => {} } };

describe('rowList', () => {
  afterEach(() => localStorage.clear());

  // 10,000 rows are sorted once for a sort, not once for each page shown.
  it('sorts again only when the rows or the sort change', () => {
    const numbers = Array.from({ length: 10_000 }, (_, i) => (i * 7919) % 10_000);
    const rows = signal(numbers);
    const value = vi.fn((n: number) => n);
    const list: Signal<RowListConfig<number>> = TestBed.runInInjectionContext(() => rowList({
      rows, count: signal(10_000), loading: signal(false), query: signal(0), whole: signal(true), ...answered,
    }, {
      key: 'spec', defaultSort: { field: 'n', direction: 'asc' },
      columns: [{ header: 'N', key: 'n', render: String, sortField: value }],
      getRowKey: String, itemName: 'number', emptyMessage: '', loadingMessage: '', ...coverage,
    }));

    expect(list().pagedItems().slice(0, 3)).toEqual([0, 1, 2]);
    expect(value).toHaveBeenCalledTimes(10_000);

    list().pageIndex.set(399);
    expect(list().pagedItems().at(-1)).toBe(9_999);
    list().pageSize.set(100);
    list().pageIndex.set(0);
    expect(list().pagedItems()).toHaveLength(100);
    expect(value).toHaveBeenCalledTimes(10_000);

    list().sort!.set({ field: 'n', direction: 'desc' });
    expect(list().pagedItems()[0]).toBe(9_999);
    expect(value).toHaveBeenCalledTimes(20_000);
  });

  it('gives totals over all its rows, and none for the first rows only or no rows', () => {
    const rows = signal([1, 2, 3]);
    const whole = signal(true);
    const list: Signal<RowListConfig<number>> = TestBed.runInInjectionContext(() => rowList({
      rows, count: signal(3), loading: signal(false), query: signal(0), whole, ...answered,
    }, {
      key: 'spec', defaultSort: { field: 'n', direction: 'asc' },
      columns: [{ header: 'Name', render: String }, { header: 'N', key: 'n', render: String }],
      getRowKey: String, itemName: 'number', emptyMessage: '', loadingMessage: '', ...coverage,
      totals: all => ({ n: String(all.reduce((sum, n) => sum + n, 0)) }),
    }));
    expect(list().totals!()).toEqual({ label: 'Total, all rows', values: { n: '6' } });

    whole.set(false);
    expect(list().totals!()).toBeUndefined();
    whole.set(true);
    rows.set([]);
    expect(list().totals!()).toBeUndefined();
  });

  it('gives the total of its first column in the label, which takes the place of that column', () => {
    const list: Signal<RowListConfig<number>> = TestBed.runInInjectionContext(() => rowList({
      rows: signal([1, 2, 3]), count: signal(3), loading: signal(false), query: signal(0), ...answered,
    }, {
      key: 'spec', defaultSort: { field: 'n', direction: 'asc' },
      columns: [{ header: 'N', key: 'n', render: String }, { header: 'Other', key: 'other', render: String }],
      getRowKey: String, itemName: 'number', emptyMessage: '', loadingMessage: '', ...coverage,
      totals: all => ({ n: `${all.length} numbers`, other: '6' }),
    }));
    expect(list().totals!()!.label).toBe('Total, all rows: 3 numbers');
    expect(list().totals!()!.values['other']).toBe('6');
  });
});
