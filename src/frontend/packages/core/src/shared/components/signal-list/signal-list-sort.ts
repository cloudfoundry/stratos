import { alphanumericCompare, detectSortContext, naturalCompare } from '../../utils/natural-sort';
import { compareVersions, lowestVersion } from '../../utils/version-sort';
import type { SignalListColumn, SignalListSort, SignalListSortLevel } from './signal-list.component';

/**
 * How a multiSort list offers its sort: by one column or by several, the
 * sort of the mode not in use, whether the sort options show, and how the
 * columns with a choice of `sorts` sort, by key.
 */
export interface SignalListSortUi {
  readonly mode?: SignalListSortMode;
  readonly single?: SignalListSortLevel;
  readonly multi?: readonly SignalListSortLevel[];
  readonly open?: boolean;
  readonly how?: SignalListSortChoices;
}

/** How texts compare: "app-2" before "app-10", the other way around, or as versions. */
export type SignalListSortKind = 'natural' | 'alphanumeric' | 'semver';

export type SignalListSortChoices = Readonly<Record<string, SignalListSortChoice>>;

export interface SignalListSortChoice {
  readonly kind?: SignalListSortKind;
  readonly caseSensitive?: boolean;
}

export type SignalListSortMode = 'single' | 'multi';

/** The kept choice, or the column's first sort when that is none of its own. */
export function sortKindOf(sorts: readonly SignalListSortKind[] = ['natural'], choice?: SignalListSortChoice): SignalListSortKind {
  return choice?.kind && sorts.includes(choice.kind) ? choice.kind : sorts[0];
}

// Compares two rows, by their place in the input.
type Level = (a: number, b: number) => number;

/**
 * Sorts rows held in the browser by `sort.field`, then by each level of
 * `sort.then` in order. A level's value comes from the column whose key
 * (or header) is the level's field: its `sortField` is a property name or
 * a function, so a function can return a rank. A field no column has is
 * read as a property of the row. Text compares in natural order, or as
 * `how` says for a column with a choice of `sorts`; with the case setting
 * of `how` when it is given, else the sort's. Numbers compare as numbers,
 * and missing values go last. Rows equal on every level keep their input
 * order. Returns a new array.
 */
export function sortSignalListRows<T>(
  rows: readonly T[],
  columns: readonly SignalListColumn<T>[],
  sort: SignalListSort,
  how?: SignalListSortChoices,
): T[] {
  const levels = [sort, ...(sort.then ?? [])].map(level => {
    const column = columns.find(c => c.sortField != null && (c.key ?? c.header) === level.field);
    const choice = how?.[level.field];
    const caseSensitive = how ? choice?.caseSensitive : sort.caseSensitive;
    return comparer(rows.map(valueOf(column, level)), level.direction, sortKindOf(column?.sorts, choice), caseSensitive);
  });
  const order = rows.map((_, i) => i);
  order.sort((a, b) => {
    for (const level of levels) {
      const d = level(a, b);
      if (d !== 0) return d;
    }
    return a - b;
  });
  return order.map(i => rows[i]);
}

export function flipLevel(level: SignalListSortLevel): SignalListSortLevel {
  return { ...level, direction: level.direction === 'asc' ? 'desc' : 'asc' };
}

function valueOf<T>(column: SignalListColumn<T> | undefined, level: SignalListSortLevel): (row: T) => unknown {
  const sortField = column?.sortField;
  if (typeof sortField === 'function') return sortField;
  const key = (sortField ?? level.field) as string;
  return (row: T) => (row as Record<string, unknown>)[key];
}

// As in the list pipelines (ViewPipeline), missing values go last in either
// direction, and numbers compare as numbers. Unlike there, NaN counts as
// missing. Among versions, a text that is none goes after them all, in
// either direction too.
function comparer(values: readonly unknown[], direction: 'asc' | 'desc', kind: SignalListSortKind, caseSensitive?: boolean): Level {
  const sign = direction === 'asc' ? 1 : -1;
  const ctx = detectSortContext(values.filter((v): v is string => typeof v === 'string'));
  const versions = kind === 'semver' ? values.map(v => (typeof v === 'string' ? lowestVersion(v) : null)) : [];
  const compareTexts = (a: string, b: string) => (kind === 'alphanumeric'
    ? alphanumericCompare(a, b, caseSensitive) * sign
    : naturalCompare(a, b, caseSensitive, direction, ctx));

  return (i, j) => {
    const [a, b] = [values[i], values[j]];
    if (isMissing(a) || isMissing(b)) return Number(isMissing(a)) - Number(isMissing(b));
    const [v, w] = [versions[i], versions[j]];
    if (v && w) return compareVersions(v, w) * sign;
    if (v || w) return v ? -1 : 1;
    if (typeof a === 'string' && typeof b === 'string') return compareTexts(a, b);
    // Not `a - b`, which is NaN for two infinite ranks.
    return a < b ? -sign : a > b ? sign : 0;
  };
}

function isMissing(value: unknown): value is null | undefined {
  return value == null || Number.isNaN(value);
}
