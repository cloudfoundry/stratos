import { EffectRef, Injectable, Injector, Signal, WritableSignal, computed, effect, inject, runInInjectionContext, signal } from '@angular/core';

import type { SignalListColumnLayout, SignalListColumnState } from './signal-list-columns';
import type { SignalListSortKind, SignalListSortUi } from './signal-list-sort';
import type { SignalListSort, SignalListSortLevel, SignalListViewMode } from './signal-list.component';

// Per-mode list state — pageSize, pageIndex, AND sort live in tuples
// indexed [card, table] so toggling viewMode preserves "where you were"
// in each mode without losing the other's value. Sort is per-mode too:
// users often want different orderings in card vs table (e.g. card view
// sorted by recency, table view sorted by name) and not have a toggle
// silently rearrange their content.
//
// Persistence scope is the list-type key (e.g. `cf-spaces`, `cf-apps`).
// The same slot is shared across CNSIs / orgs — pageSize/sort/etc. are
// UI preferences, not per-deployment facts.
//
// Keying: `stratos.list-state.v1.<list-type>` in localStorage. Versioned
// so the schema can evolve without breaking older browsers.

const STORAGE_PREFIX = 'stratos.list-state.v1.';

export type ModeTuple<T> = readonly [card: T, table: T];
// Backwards-compat alias retained for callers that imported the
// number-specific name; prefer `ModeTuple<number>` going forward.
export type ModeIndexedTuple = ModeTuple<number>;

export interface ListStateDefaults {
  viewMode: SignalListViewMode;
  pageSize: ModeTuple<number>;
  pageIndex: ModeTuple<number>;
  sort: ModeTuple<SignalListSort>;
}

// What is kept: the settings of every list, and those only some lists have.
interface KeptListState extends ListStateDefaults {
  readonly sortUi?: SignalListSortUi;
  readonly columns?: SignalListColumnState;
}

export interface BoundListState {
  // Persisted state — write directly for clearFilters/programmatic resets.
  readonly viewMode: WritableSignal<SignalListViewMode>;
  readonly pageSizeByMode: WritableSignal<ModeTuple<number>>;
  readonly pageIndexByMode: WritableSignal<ModeTuple<number>>;
  readonly sortByMode: WritableSignal<ModeTuple<SignalListSort>>;

  // Mode-active "current" views — what the SignalListComponent reads
  // and writes via the dropdown / sortable headers. Reads return the
  // slot for the active viewMode; writes update only that slot.
  readonly pageSize: WritableSignal<number>;
  readonly pageIndex: WritableSignal<number>;
  readonly sort: WritableSignal<SignalListSort>;

  // One sort for both views, for a list whose table and cards sort alike:
  // it reads the table's slot and writes both.
  readonly sharedSort: WritableSignal<SignalListSort>;
  // For SignalListConfig.sortUi and .columnState; empty until changed.
  readonly sortUi: WritableSignal<SignalListSortUi>;
  readonly columnState: WritableSignal<SignalListColumnState>;

  // Scope-aware page reset (#5670). Config services call this from every
  // initialize path with a key describing the data set about to load
  // (cnsi guids, org/space locks, app guid, …). Same key as last time →
  // the user is returning to the same list (e.g. wall → app detail →
  // wall) and their position is preserved. Different key → new data set,
  // both mode slots reset to page 0 so a position from the previous
  // scope can't carry over. The first call only records the scope.
  resetPageOnScopeChange(scopeKey: string): void;
}

@Injectable({ providedIn: 'root' })
export class ListStateStore {
  private readonly injector = inject(Injector);

  // Root singleton: callers bind a fixed key once, so today nothing
  // accumulates. Capturing the persistence effect per key keeps it that
  // way defensively — a re-bind of the same key destroys the prior effect
  // instead of leaving an orphan running against the abandoned signals.
  private readonly persistEffects = new Map<string, EffectRef>();

  bind(key: string, defaults: ListStateDefaults): BoundListState {
    const persisted = this.read(key);
    const initial: ListStateDefaults = persisted ?? defaults;

    const viewMode = signal(initial.viewMode);
    const pageSizeByMode = signal(initial.pageSize);
    // pageIndex is deliberately NOT restored from storage: page position
    // is navigation state, not a preference — a restored index from a
    // previous session points into whatever data set happened to be
    // loaded back then and can land past the end of today's (#5670).
    // In-memory position within a session is unaffected.
    const pageIndexByMode = signal(defaults.pageIndex);
    const sortByMode = signal(initial.sort);
    const sortUi = signal<SignalListSortUi>(persisted?.sortUi ?? {});
    const columnState = signal<SignalListColumnState>(persisted?.columns ?? {});

    const pageSize = makeModeSignal(viewMode, pageSizeByMode);
    const pageIndex = makeModeSignal(viewMode, pageIndexByMode);
    const sort = makeModeSignal(viewMode, sortByMode);
    const sharedSort = makeWritable(computed(() => sortByMode()[1]), v => sortByMode.set([v, v]));

    // Persist on any change. Effect runs in a dedicated injection context
    // so config services can call bind() outside an injection context
    // (e.g. inside a field initializer).
    this.persistEffects.get(key)?.destroy();
    runInInjectionContext(this.injector, () => {
      this.persistEffects.set(key, effect(() => {
        const snapshot: KeptListState = {
          viewMode: viewMode(),
          pageSize: pageSizeByMode(),
          pageIndex: pageIndexByMode(),
          sort: sortByMode(),
          ...(isEmpty(sortUi()) ? {} : { sortUi: sortUi() }),
          ...(isEmpty(columnState()) ? {} : { columns: columnState() }),
        };
        this.write(key, snapshot);
      }));
    });

    let lastScopeKey: string | undefined;
    const resetPageOnScopeChange = (scopeKey: string): void => {
      if (lastScopeKey !== undefined && lastScopeKey !== scopeKey) {
        pageIndexByMode.set(defaults.pageIndex);
      }
      lastScopeKey = scopeKey;
    };

    return { viewMode, pageSizeByMode, pageIndexByMode, sortByMode, pageSize, pageIndex, sort, sharedSort, sortUi, columnState, resetPageOnScopeChange };
  }

  private read(key: string): KeptListState | null {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<KeptListState>;
      // Schema-tolerant read: every field must be present and shape-correct
      // or we fall back to defaults. Keeps us robust to schema drift across
      // versions even though the prefix is versioned. An optional field that
      // is missing or malformed falls back alone.
      if (
        (parsed.viewMode === 'card' || parsed.viewMode === 'table') &&
        isNumberTuple(parsed.pageSize) &&
        isNumberTuple(parsed.pageIndex) &&
        isSortTuple(parsed.sort)
      ) {
        const { viewMode, pageSize, pageIndex, sort, sortUi, columns } = parsed;
        return {
          viewMode, pageSize, pageIndex, sort,
          ...(isSortUi(sortUi) ? { sortUi } : {}),
          ...(isColumnState(columns) ? { columns } : {}),
        };
      }
    } catch {
      // Corrupt JSON or unavailable storage — fall through to defaults.
    }
    return null;
  }

  private write(key: string, value: KeptListState): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    } catch {
      // Quota exceeded or storage disabled — drop on the floor; the
      // in-memory signals still drive the UI for the current session.
    }
  }
}

// Returns a signal-callable that reads the slot of `tuple` for the
// current `viewMode`, and whose .set/.update mutate only that slot.
// Reactive: depends on both viewMode and tuple via the inner computed.
function makeModeSignal<T>(
  viewMode: Signal<SignalListViewMode>,
  tuple: WritableSignal<ModeTuple<T>>,
): WritableSignal<T> {
  const read = computed(() => tuple()[viewMode() === 'card' ? 0 : 1]);
  return makeWritable(read, v => {
    tuple.update(([c, t]) => viewMode() === 'card' ? [v, t] as const : [c, v] as const);
  });
}

function makeWritable<T>(read: Signal<T>, write: (value: T) => void): WritableSignal<T> {
  const callable = (() => read()) as WritableSignal<T>;
  callable.set = write;
  callable.update = (fn: (cur: T) => T): void => {
    callable.set(fn(read()));
  };
  callable.asReadonly = () => read;
  return callable;
}

function isNumberTuple(v: unknown): v is ModeTuple<number> {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';
}

function isSortTuple(v: unknown): v is ModeTuple<SignalListSort> {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    isSort(v[0]) &&
    isSort(v[1])
  );
}

function isSort(v: unknown): v is SignalListSort {
  if (!isSortLevel(v)) return false;
  const s = v as Partial<SignalListSort>;
  // `caseSensitive` is optional; missing or boolean both pass.
  if (s.caseSensitive !== undefined && typeof s.caseSensitive !== 'boolean') return false;
  // `then` is optional; when present, every further level must be sound.
  return s.then === undefined || (Array.isArray(s.then) && s.then.every(isSortLevel));
}

function isSortLevel(v: unknown): v is SignalListSortLevel {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<SignalListSortLevel>;
  // Empty field is rejected: a stored `{field:""}` was observed in older
  // sessions and trips ViewPipeline into reading `row[""] = undefined`,
  // collapsing every row to "equal" and emitting insertion order. Reject
  // here so bind() falls back to the caller's named defaults.
  if (typeof s.field !== 'string' || s.field.length === 0) return false;
  return s.direction === 'asc' || s.direction === 'desc';
}

function isEmpty(v: object): boolean {
  return Object.keys(v).length === 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isSortUi(v: unknown): v is SignalListSortUi {
  return isRecord(v)
    && (v['mode'] === undefined || v['mode'] === 'single' || v['mode'] === 'multi')
    && (v['single'] === undefined || isSortLevel(v['single']))
    && (v['multi'] === undefined || (Array.isArray(v['multi']) && v['multi'].every(isSortLevel)))
    && (v['open'] === undefined || typeof v['open'] === 'boolean')
    && (v['how'] === undefined || (isRecord(v['how']) && Object.values(v['how']).every(isSortChoice)));
}

const SORT_KINDS: Record<SignalListSortKind, true> = { natural: true, alphanumeric: true, semver: true };

function isSortChoice(v: unknown): boolean {
  return isRecord(v)
    && (v['kind'] === undefined || (typeof v['kind'] === 'string' && Object.hasOwn(SORT_KINDS, v['kind'])))
    && (v['caseSensitive'] === undefined || typeof v['caseSensitive'] === 'boolean');
}

function isColumnState(v: unknown): v is SignalListColumnState {
  return isRecord(v) && [v['table'], v['card']].every(layout => layout === undefined || isColumnLayout(layout));
}

function isColumnLayout(v: unknown): v is SignalListColumnLayout {
  const isKeys = (keys: unknown) => keys === undefined || (Array.isArray(keys) && keys.every(k => typeof k === 'string'));
  return isRecord(v) && isKeys(v['order']) && isKeys(v['hidden']) && isKeys(v['fixed']) && isKeys(v['wrap'])
    && (v['widths'] === undefined || (isRecord(v['widths']) && Object.values(v['widths']).every(n => typeof n === 'number' && n > 0)));
}
