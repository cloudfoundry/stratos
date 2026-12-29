import { describe, it, expect, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ListStateStore, ListStateDefaults } from './list-state-store.service';

const DEFAULTS: ListStateDefaults = {
  viewMode: 'table',
  pageSize: [24, 25],
  pageIndex: [0, 0],
  sort: [{ field: 'name', direction: 'asc' }, { field: 'name', direction: 'asc' }],
};

function store(): ListStateStore {
  return TestBed.inject(ListStateStore);
}

beforeEach(() => {
  TestBed.resetTestingModule();
  localStorage.clear();
});

describe('ListStateStore', () => {
  it('restores persisted preferences but never pageIndex (#5670)', () => {
    // A prior session left the list on page 14 — position is navigation
    // state, not a preference; restoring it is how a stale index lands on
    // a fresh visit and blanks a smaller list.
    localStorage.setItem('stratos.list-state.v1.test-list', JSON.stringify({
      viewMode: 'card',
      pageSize: [6, 25],
      pageIndex: [14, 3],
      sort: DEFAULTS.sort,
    }));
    const state = store().bind('test-list', DEFAULTS);
    expect(state.viewMode()).toBe('card');
    expect(state.pageSizeByMode()).toEqual([6, 25]);
    expect(state.pageIndexByMode()).toEqual([0, 0]);
  });

  describe('sort levels', () => {
    const levels = {
      field: 'severity', direction: 'desc' as const,
      then: [{ field: 'app', direction: 'asc' as const }, { field: 'pkg', direction: 'desc' as const }],
    };

    it('keeps the further levels with the rest of the sort', () => {
      const state = store().bind('test-list', DEFAULTS);
      state.sort.set(levels);
      TestBed.tick();

      TestBed.resetTestingModule();
      expect(store().bind('test-list', DEFAULTS).sort()).toEqual(levels);
    });

    it('drops the stored levels when the sort is cleared to the default', () => {
      const state = store().bind('test-list', DEFAULTS);
      state.sort.set(levels);
      TestBed.tick();
      state.sort.set({ field: 'name', direction: 'asc' });
      TestBed.tick();

      TestBed.resetTestingModule();
      expect(store().bind('test-list', DEFAULTS).sort()).toEqual({ field: 'name', direction: 'asc' });
    });

    it.each([
      ['not a list', { field: 'app', direction: 'asc' }],
      ['a level without a field', [{ field: '', direction: 'asc' }]],
      ['a level without a direction', [{ field: 'app' }]],
    ])('falls back to the defaults when the stored levels are malformed: %s', (_what, then) => {
      localStorage.setItem('stratos.list-state.v1.test-list', JSON.stringify({
        viewMode: 'table',
        pageSize: [24, 25],
        pageIndex: [0, 0],
        sort: [DEFAULTS.sort[0], { field: 'severity', direction: 'desc', then }],
      }));
      expect(store().bind('test-list', DEFAULTS).sort()).toEqual(DEFAULTS.sort[1]);
    });
  });

  // One sort for the table and the cards, for lists that offer both the same.
  describe('sharedSort', () => {
    it('reads the table slot, and writes both', () => {
      const bySize = { field: 'size', direction: 'desc' as const };
      const state = store().bind('test-list', { ...DEFAULTS, viewMode: 'card', sort: [bySize, DEFAULTS.sort[1]] });
      expect(state.sharedSort()).toEqual(DEFAULTS.sort[1]);

      state.sharedSort.set({ field: 'app', direction: 'asc' });
      expect(state.sortByMode()).toEqual([{ field: 'app', direction: 'asc' }, { field: 'app', direction: 'asc' }]);
      state.sharedSort.update(sort => ({ ...sort, direction: 'desc' }));
      expect(state.sharedSort.asReadonly()()).toEqual({ field: 'app', direction: 'desc' });
    });
  });

  describe('sort settings and columns', () => {
    // The list ignores the alignment alone (see columnAlign).
    it('keep the columns when an alignment in them is not known', () => {
      const columns = { table: { hidden: ['a'], align: { b: { content: 'diagonal' } } } };
      localStorage.setItem('stratos.list-state.v1.test-list', JSON.stringify({ ...DEFAULTS, columns }));
      expect(store().bind('test-list', DEFAULTS).columnState()).toEqual(columns);
    });

    const KEY = 'stratos.list-state.v1.test-list';
    const required = { viewMode: 'card', pageSize: [6, 25], pageIndex: [0, 0], sort: DEFAULTS.sort };
    const sortUi = { mode: 'multi' as const, single: { field: 'app', direction: 'asc' as const }, multi: [{ field: 'pkg', direction: 'desc' as const }], open: true,
      how: { app: { kind: 'alphanumeric' as const, caseSensitive: true } } };
    const columns = { table: { order: ['b', 'a'], hidden: ['c'], widths: { a: 120 }, wrap: ['a'] }, card: { hidden: ['b'] } };

    it('are kept with the rest', () => {
      const state = store().bind('test-list', DEFAULTS);
      expect([state.sortUi(), state.columnState()]).toEqual([{}, {}]);
      state.sortUi.set(sortUi);
      state.columnState.set(columns);
      TestBed.tick();

      TestBed.resetTestingModule();
      const again = store().bind('test-list', DEFAULTS);
      expect([again.sortUi(), again.columnState()]).toEqual([sortUi, columns]);
    });

    it('add nothing to what a list without them keeps', () => {
      store().bind('test-list', DEFAULTS);
      TestBed.tick();
      expect(Object.keys(JSON.parse(localStorage.getItem(KEY)!)).sort()).toEqual(['pageIndex', 'pageSize', 'sort', 'viewMode']);
    });

    it.each([
      ['sort settings of another shape', { sortUi: 'multi', columns }, {}, columns],
      ['an unknown mode', { sortUi: { mode: 'triple' }, columns }, {}, columns],
      ['a malformed kept level', { sortUi: { single: { field: '' } }, columns }, {}, columns],
      ['malformed kept levels', { sortUi: { multi: [{ field: 'a' }] }, columns }, {}, columns],
      ['an unknown sort of a column', { sortUi: { how: { app: { kind: 'numeric' } } }, columns }, {}, columns],
      ['a case setting that is no yes or no', { sortUi: { how: { app: { caseSensitive: 1 } } }, columns }, {}, columns],
      ['columns of another shape', { sortUi, columns: [] }, sortUi, {}],
      ['an order that is no list', { sortUi, columns: { table: { order: 'a' } } }, sortUi, {}],
      ['a hidden column that is no key', { sortUi, columns: { card: { hidden: [1] } } }, sortUi, {}],
      ['a fixed column that is no key', { sortUi, columns: { table: { fixed: [null] } } }, sortUi, {}],
      ['a width that is no number', { sortUi, columns: { table: { widths: { a: '9' } } } }, sortUi, {}],
      ['a wrapped column that is no key', { sortUi, columns: { table: { wrap: [1] } } }, sortUi, {}],
      ['a width of nothing', { sortUi, columns: { table: { widths: { a: 0 } } } }, sortUi, {}],
      ['neither, as kept until now', {}, {}, {}],
    ])('fall back alone when malformed: %s', (_what, stored, ui, cols) => {
      localStorage.setItem(KEY, JSON.stringify({ ...required, ...stored }));
      const state = store().bind('test-list', DEFAULTS);
      expect(state.pageSizeByMode()).toEqual([6, 25]);
      expect(state.viewMode()).toBe('card');
      expect([state.sortUi(), state.columnState()]).toEqual([ui, cols]);
    });
  });

  describe('resetPageOnScopeChange', () => {
    it('keeps the page position when the scope is unchanged', () => {
      const state = store().bind('test-list', DEFAULTS);
      state.resetPageOnScopeChange('cf-1');
      state.pageIndex.set(4);
      state.resetPageOnScopeChange('cf-1');
      expect(state.pageIndex()).toBe(4);
    });

    it('resets both mode slots when the scope changes', () => {
      const state = store().bind('test-list', DEFAULTS);
      state.resetPageOnScopeChange('org-1');
      state.pageIndexByMode.set([2, 5]);
      state.resetPageOnScopeChange('org-2');
      expect(state.pageIndexByMode()).toEqual([0, 0]);
    });

    it('first call records the scope without disturbing position', () => {
      const state = store().bind('test-list', DEFAULTS);
      state.pageIndex.set(3);
      state.resetPageOnScopeChange('cf-1');
      expect(state.pageIndex()).toBe(3);
    });
  });
});
