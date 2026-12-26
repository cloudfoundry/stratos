import { detectSortContext, naturalCompare, NaturalSortContext } from '../../utils/natural-sort';
import type { SignalListColumn, SignalListSort, SignalListSortLevel } from './signal-list.component';

/**
 * How a multiSort list offers its sort: by one column or by several, the
 * sort of the mode not in use, and whether the sort options show.
 */
export interface SignalListSortUi {
  readonly mode?: SignalListSortMode;
  readonly single?: SignalListSortLevel;
  readonly multi?: readonly SignalListSortLevel[];
  readonly open?: boolean;
}

export type SignalListSortMode = 'single' | 'multi';

interface Level {
  readonly direction: 'asc' | 'desc';
  readonly values: readonly unknown[];
  readonly ctx: NaturalSortContext;
}

/**
 * Sorts rows held in the browser by `sort.field`, then by each level of
 * `sort.then` in order. A level's value comes from the column whose key
 * (or header) is the level's field: its `sortField` is a property name or
 * a function, so a function can return a rank. A field no column has is
 * read as a property of the row. Text compares in natural order with the
 * sort's case setting, numbers as numbers, and missing values go last.
 * Rows equal on every level keep their input order. Returns a new array.
 */
export function sortSignalListRows<T>(
  rows: readonly T[],
  columns: readonly SignalListColumn<T>[],
  sort: SignalListSort,
): T[] {
  const levels: Level[] = [sort, ...(sort.then ?? [])].map(level => {
    const value = valueOf(columns, level);
    const values = rows.map(value);
    const strings = values.filter((v): v is string => typeof v === 'string');
    return { direction: level.direction, values, ctx: strings.length > 0 ? detectSortContext(strings) : {} };
  });
  const order = rows.map((_, i) => i);
  order.sort((a, b) => {
    for (const level of levels) {
      const d = compareValues(level.values[a], level.values[b], sort.caseSensitive, level.direction, level.ctx);
      if (d !== 0) return d;
    }
    return a - b;
  });
  return order.map(i => rows[i]);
}

export function flipLevel(level: SignalListSortLevel): SignalListSortLevel {
  return { ...level, direction: level.direction === 'asc' ? 'desc' : 'asc' };
}

function valueOf<T>(columns: readonly SignalListColumn<T>[], level: SignalListSortLevel): (row: T) => unknown {
  const sortField = columns.find(c => c.sortField != null && (c.key ?? c.header) === level.field)?.sortField;
  if (typeof sortField === 'function') return sortField;
  const key = (sortField ?? level.field) as string;
  return (row: T) => (row as Record<string, unknown>)[key];
}

// As in the list pipelines (ViewPipeline), missing values go last in either
// direction, numbers compare as numbers and text in natural order. Unlike
// there, NaN counts as missing.
function compareValues(
  a: unknown,
  b: unknown,
  caseSensitive: boolean | undefined,
  direction: 'asc' | 'desc',
  ctx: NaturalSortContext,
): number {
  if (isMissing(a) || isMissing(b)) return Number(isMissing(a)) - Number(isMissing(b));
  const sign = direction === 'asc' ? 1 : -1;
  if (typeof a === 'string' && typeof b === 'string') return naturalCompare(a, b, caseSensitive, direction, ctx);
  // Not `a - b`, which is NaN for two infinite ranks.
  return a < b ? -sign : a > b ? sign : 0;
}

function isMissing(value: unknown): value is null | undefined {
  return value == null || Number.isNaN(value);
}
