import { OutputEmitterRef, Signal, WritableSignal, computed, effect, inject, isSignal, linkedSignal, resource } from '@angular/core';
import {
  ListStateStore, PAGE_SIZE_ALL, SignalListColumn, SignalListConfig, SignalListSort, SignalListSortKind, pillClasses, resolvePageSize, sortSignalListRows,
} from '@stratosui/core';
import {
  Buildpack,
  CVE,
  Filters,
  Foundation,
  Outcome,
  PAGE_SIZE,
  Package,
  SEVERITIES,
  Severity,
  Summary,
  VulnscanHost,
  listIn,
  queriesFor,
  settle,
  sumCounts,
} from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { MissingCf } from './coverage';
import { lastRead } from './last-read';
import { PAGE_STATISTICS } from './page-statistics';

/** The scanner's aggregate lists, by the name that is both their route and their field in the answer. */
export interface Aggregates {
  cves: CVE[];
  packages: Package[];
  buildpacks: Buildpack[];
}

/**
 * One aggregate list from each CF the filters keep, each asked once. An
 * answer without the list is that CF's failure.
 */
export function askLists<K extends keyof Aggregates>(
  host: VulnscanHost,
  fs: Foundation[],
  f: Filters,
  kind: K,
  signal: AbortSignal,
): Promise<Outcome<Pick<Aggregates, K>>[]> {
  const asked = queriesFor(f, fs);
  return settle(
    asked.map(a => a.foundation),
    async (foundation, i) => {
      const answer = await host.call<Pick<Aggregates, K> | null>(foundation.id, 'POST', `/v1/${kind}`, asked[i].body, signal);
      listIn<unknown>(answer?.[kind], kind);
      return answer!;
    },
    signal,
  );
}

/** Whether a view has read what it shows: `updating` while it still shows the rows of before. */
export type ViewState = 'loading' | 'updating' | 'ready';

/** What a view tells the page of its list. */
export interface ListReport {
  state: ViewState;
  /** The CFs asked whose answer is missing or broke off, as they become known. */
  failed: Outcome<unknown>[];
  /** The first rows for these filters are shown, while the rest is read. */
  begun: boolean;
  /** Every CF asked failed, and there is no row of any. */
  unanswered: boolean;
  /** Rows of the page shown are still to be read. */
  unread: boolean;
}

/** Shown in place of those rows, and said by the page's status region. */
export const READING_ROWS = 'Reading the rows of this page…';

/**
 * One aggregate list for the filters, merged over the CFs. The rows last
 * read stay until the next ones are. Call it where a component's fields
 * are set.
 */
export function aggregateRows<K extends keyof Aggregates>(
  foundations: Signal<Foundation[]>,
  filters: Signal<Filters>,
  kind: K,
  merge: (outcomes: Outcome<Pick<Aggregates, K>>[]) => Aggregates[K],
): ListRows<Aggregates[K][number]> {
  const host = inject(VULNSCAN_HOST);
  const answers = resource({
    params: () => ({ fs: foundations(), f: filters() }),
    loader: async ({ params, abortSignal }) => {
      const outcomes = await askLists(host, params.fs, params.f, kind, abortSignal);
      return { outcomes, rows: merge(outcomes) };
    },
  });
  const read = lastRead(answers);
  const rows = computed(() => read()?.rows ?? []);
  const count = computed(() => rows().length);
  const outcomes = computed<Outcome<unknown>[]>(() => {
    const error = answers.error();
    return error ? allFailed(foundations(), filters(), error) : read()?.outcomes ?? [];
  });
  return {
    rows,
    count,
    loading: answers.isLoading,
    query: rows,
    asked: computed(() => outcomes().length),
    failed: computed(() => outcomes().filter(o => !o.ok)),
    outdated: answers.isLoading,
    reload: () => void answers.reload(),
  };
}

/** The sorts of a column of names, and of one of versions. */
export const NAME_SORTS: readonly SignalListSortKind[] = ['natural', 'alphanumeric'];
export const VERSION_SORTS: readonly SignalListSortKind[] = ['semver', 'natural'];

/**
 * The column with the vulnerabilities' titles, to spread into a list's
 * columns: none until a row has a title, which an older scanner never
 * gives. Once there, it stays while the view does, so that filters that
 * leave no titled row take neither it nor a sort by it away. Call it
 * where a component's fields are set.
 */
export function titleColumns<T extends { title?: string }>(rows: Signal<T[]>): Signal<SignalListColumn<T>[]> {
  const seen = linkedSignal<T[], boolean>({ source: rows, computation: (now, previous) => !!previous?.value || now.some(r => !!r.title) });
  return computed(() => (seen()
    ? [{ header: 'Title', key: 'title', sortField: r => r.title || null, render: r => r.title ?? '', wrap: true, widthHint: '16rem' }]
    : []));
}

const SIZES = [10, 25, 50, 100];
const DEFAULT_SIZE = 25;

/**
 * The page sizes for a list of `count` rows: those below it, the first in
 * any case, and All for a whole list of no more rows than a scanner
 * gives in one answer. The list itself adds the size in use when it is
 * not among them.
 */
export function pageSizes(count: number, whole: boolean): number[] {
  const sizes = SIZES.filter((size, i) => i === 0 || size < count);
  return whole && count <= PAGE_SIZE ? [...sizes, PAGE_SIZE_ALL] : sizes;
}

export interface ListRows<T> {
  rows: Signal<T[]>;
  /** The rows the paginator counts: more than `rows` while the rest is being read. */
  count: Signal<number>;
  loading: Signal<boolean>;
  /** What the rows answer: a change of it goes back to the first page. */
  query: Signal<unknown>;
  /** How many CFs the rows were asked of. */
  asked: Signal<number>;
  /** Those of them whose answer is missing or broke off. */
  failed: Signal<Outcome<unknown>[]>;
  /** False while the list holds only the first of the query's rows: a sort or All would be of just those. */
  whole?: Signal<boolean>;
  /** True while the rows are those of earlier filters: what they lack is read no more. */
  outdated?: Signal<boolean>;
  /** Asks for the list again. */
  reload: () => void;
}

export interface RowListConfig<T> extends SignalListConfig<T> {
  /** Rows of the page shown are still to be read: the range counts them, the list does not have them. */
  unread: Signal<boolean>;
  state: Signal<ViewState>;
  /** Every row the list has, and the CFs whose answer is missing or broke off: what its statistics count. */
  rows: Signal<T[]>;
  failed: Signal<Outcome<unknown>[]>;
  /** Every CF asked failed, and there is no row of any: the list itself says so. */
  unanswered: Signal<boolean>;
}

export interface ListOptions<T> {
  /** The list's own name: its sort, columns, view and page size are kept under it. */
  key: string;
  defaultSort: SignalListSort;
  /** A signal where the view's inputs or rows decide which there are. One that can go again has no `sortField`: a kept sort by it would sort nothing. */
  columns: SignalListColumn<T>[] | Signal<SignalListColumn<T>[]>;
  getRowKey: (row: T) => string;
  itemName: string;
  /** What tells a row from the next, where the first column does not. */
  rowName?: (row: T) => string;
  /** Shown for no rows when every CF asked answered. */
  emptyMessage: string | Signal<string>;
  /** Shown when no CF asked answered; of the vulnerabilities when left out. */
  errorMessage?: string;
  loadingMessage: string;
  /**
   * The text under each column, by its key, that sums the column over all
   * the rows. That of the first column goes on the label, which takes the
   * place of it, so it names what it counts.
   */
  totals?: (rows: T[]) => Record<string, string>;
  /** The CFs the filters name that were not asked. */
  missing: Signal<MissingCf[]>;
  /** The view's outputs: what its list comes to, and that the person asks again after no CF answered. */
  changed: Pick<OutputEmitterRef<ListReport>, 'emit'>;
  retried: Pick<OutputEmitterRef<void>, 'emit'>;
}

/** A signal list over rows held in the browser, sorted and a page at a time. Call it where a component's fields are set. */
export function rowList<T>(
  { rows, count, loading, query, asked, failed, whole, outdated, reload }: ListRows<T>,
  { key, defaultSort, columns: given, totals, missing, changed, retried, emptyMessage, ...list }: ListOptions<T>,
): Signal<RowListConfig<T>> {
  const columns = computed(() => (isSignal(given) ? given() : given));
  const { pageSize: kept, sharedSort: sort, sortUi, viewMode, columnState } = inject(ListStateStore).bind(`vulnscan-${key}`, {
    viewMode: 'table',
    pageSize: [DEFAULT_SIZE, DEFAULT_SIZE],
    pageIndex: [0, 0],
    sort: [defaultSort, defaultSort],
  });
  const pageIndex: WritableSignal<number> = linkedSignal({ source: query, computation: () => 0 });
  const isWhole = computed(() => whole?.() ?? true);
  const sorted = computed(() => (isWhole() ? sortSignalListRows(rows(), columns(), sort(), sortUi().how ?? {}) : rows()));
  const options = computed(() => pageSizes(count(), isWhole()));
  // A kept choice of All stays kept while a list cannot have it: only the
  // size in use, which the list shows, is another.
  const used = computed(() => (kept() === PAGE_SIZE_ALL && !options().includes(PAGE_SIZE_ALL) ? SIZES[SIZES.length - 1] : kept()));
  const pageSize = Object.assign(() => used(), { set: kept.set, update: kept.update, asReadonly: () => used }) as WritableSignal<number>;
  const size = computed(() => resolvePageSize(pageSize(), count()));
  const totalPages = computed(() => Math.max(1, Math.ceil(count() / size())));

  const start = computed(() => Math.min(pageIndex(), totalPages() - 1) * size());
  const end = computed(() => Math.min(start() + size(), count()));

  // No rows is an all-clear only from the CFs that could be read: the list says
  // so when all of them failed, when some did, and when none was asked.
  const noneAnswered = computed(() => count() === 0 && asked() > 0 && failed().length === asked());
  const unanswered = computed(() => !loading() && noneAnswered());
  const empty = computed(() => {
    if (asked() === 0 && missing().length > 0) {
      return `No scanner was asked. ${missing().map(m => m.line).join('. ')}`;
    }
    const none = isSignal(emptyMessage) ? emptyMessage() : emptyMessage;
    return failed().length + missing().length > 0 ? `${none} in the Cloud Foundry endpoints that could be read` : none;
  });

  const unread = computed(() => !outdated?.() && rows().length < end());
  const state = computed<ViewState>(() => (!loading() ? 'ready' : rows().length > 0 ? 'updating' : 'loading'));
  const begun = computed(() => state() === 'updating' && !outdated?.());
  effect(() => changed.emit({ state: state(), failed: failed(), begun: begun(), unanswered: noneAnswered(), unread: unread() }));
  const retry = () => {
    reload();
    retried.emit();
  };

  const base: Omit<RowListConfig<T>, 'columns'> = {
    rows,
    failed,
    unanswered: noneAnswered,
    statistics: inject(PAGE_STATISTICS, { optional: true }) ?? undefined,
    pagedItems: computed(() => sorted().slice(start(), end())),
    unread,
    state,
    totalFilteredResults: count,
    totalPages,
    pageIndex,
    pageSize,
    isAnyLoading: loading,
    errorsByCnsi: computed(() => new Map(unanswered() ? failed().map(o => [o.foundation.id, o]) : [])),
    errorMessage: 'The vulnerabilities could not be read',
    // A sum of the first rows only would pass for the sum of them all.
    totals: computed(() => {
      if (!totals || !isWhole() || rows().length === 0) {
        return undefined;
      }
      const values = totals(rows());
      const first = values[columns()[0].key ?? ''];
      return { label: first ? `Total, all rows: ${first}` : 'Total, all rows', values };
    }),
    viewMode,
    columnState,
    ...list,
  };
  return computed(() => ({
    ...base,
    columns: columns(),
    pageSizeOptions: options(),
    emptyMessage: empty(),
    ...(unanswered() ? { onRefresh: retry } : {}),
    ...(isWhole() ? { sort, sortUi, multiSort: true, defaultSort } : {}),
  }));
}

/** Every CF the filters ask, as failed: for a read that broke on an answer no one CF can be blamed for. */
export function allFailed(fs: Foundation[], f: Filters, error: Error): Outcome<never>[] {
  return queriesFor(f, fs).map(({ foundation }) => ({ foundation, ok: false, coverage: 'unread', message: error.message }));
}

/** The sum over the rows of each count named, as the text under its column. */
export function sumTexts<K extends string>(rows: Record<NoInfer<K>, number>[], keys: readonly K[]): Record<string, string> {
  return Object.fromEntries(Object.entries<number>(sumCounts(rows, keys)).map(([key, n]) => [key, String(n)]));
}

/** A no-break space: a text in a narrow column breaks elsewhere. */
const NBSP = ' ';

/** A count and what it is of, as "1 app" or "2 apps", on one line. */
export function counted(n: number, thing: string): string {
  return `${n}${NBSP}${n === 1 ? thing : `${thing}s`}`;
}

/** The affected instances, to go on the affected apps; nothing where there are none, and no number for apps that could not be read. */
export function instancesOf({ set, running, unknown_apps }: NonNullable<Summary['instances']>): string {
  const some = set.total === 0 ? '' : `, ${set.affected} of ${counted(set.total, 'instance')} (${running.affected} of the ${running.total} running)`;
  return unknown_apps === 0 ? some : `${some}, not counting the instances of ${counted(unknown_apps, 'app')} that could not be read`;
}

/**
 * Counts by severity, worst first, as "CRITICAL 2, HIGH 1", which
 * breaks only after a comma. A scanner can leave the counts out.
 */
export function severityCounts(by: Record<string, number> | null | undefined): string {
  const counts = SEVERITIES.filter(s => (by?.[s] ?? 0) > 0).map(s => `${s}${NBSP}${by?.[s]}`);
  return counts.length > 0 ? counts.join(', ') : 'none';
}

/**
 * Sorts severity counts by the worst severity's count, then the next
 * one's: the list compares the numbers in a text one after the other.
 */
export function severityCountsKey(by: Record<string, number>): string {
  return SEVERITIES.map(s => by[s] ?? 0).join(' ');
}

export function severityPill(s: Severity): 'danger' | 'warning' | 'neutral' {
  if (s === 'CRITICAL' || s === 'HIGH') {
    return 'danger';
  }
  return s === 'MEDIUM' ? 'warning' : 'neutral';
}

/** The classes of that pill, outside a list. */
export function severityClass(s: Severity): string {
  return pillClasses(severityPill(s));
}
