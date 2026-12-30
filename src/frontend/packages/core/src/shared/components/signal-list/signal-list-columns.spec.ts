import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SignalListColumnState, arrangeColumns, columnAlign, pinColumns, startLayout } from './signal-list-columns';
import { SignalListComponent } from './signal-list.component';
import type { SignalListColumn, SignalListConfig, SignalListSort, SignalListTotals, SignalListViewMode } from './signal-list.component';

interface Row { name: string; apps: number; note: string; route: string }

const NAME: SignalListColumn<Row> = { header: 'Name', key: 'name', sortField: 'name', render: r => r.name, widthHint: '12rem' };
const NOTE: SignalListColumn<Row> = { header: 'Note', render: r => r.note };
const APPS: SignalListColumn<Row> = { header: 'Apps', key: 'apps', sortField: 'apps', render: r => String(r.apps), widthHint: '5rem' };
const ROUTE: SignalListColumn<Row> = { header: 'Route', key: 'route', sortField: 'route', render: r => r.route };
const SELECT: SignalListColumn<Row> = {
  header: '', key: 'select', kind: 'checkbox', render: () => '', checkbox: { selectedKeys: signal<ReadonlySet<string>>(new Set()) },
};
const MENU: SignalListColumn<Row> = { header: '', key: 'menu', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => undefined }] };

describe('arrangeColumns', () => {
  const COLUMNS = [NAME, NOTE, SELECT, APPS, ROUTE, MENU];
  const shown = (layout: Parameters<typeof arrangeColumns>[1], card = false) =>
    arrangeColumns(COLUMNS, layout, card).filter(c => c.shown).map(c => c.key);

  it('puts the choice and menu columns first, then the title, then the rest as saved', () => {
    expect(shown({})).toEqual(['select', 'menu', 'name', 'Note', 'apps', 'route']);
    expect(shown({ order: ['route', 'Note', 'apps'] })).toEqual(['select', 'menu', 'name', 'route', 'Note', 'apps']);
  });

  it('drops saved keys the list lacks and puts new columns last', () => {
    expect(shown({ order: ['gone', 'route', 'name'], hidden: ['gone'] })).toEqual(['select', 'menu', 'name', 'route', 'Note', 'apps']);
  });

  it('hides the title in the table only, and a choice column never', () => {
    const hidden = ['name', 'apps', 'select'];
    expect(shown({ hidden })).toEqual(['select', 'menu', 'Note', 'route']);
    expect(shown({ hidden }, true)).toEqual(['select', 'menu', 'name', 'Note', 'route']);
  });

  it('puts the fixed columns first, the title before the rest of its group', () => {
    expect(shown({ fixed: ['route', 'name'] })).toEqual(['select', 'menu', 'name', 'route', 'Note', 'apps']);
    expect(shown({ fixed: ['route', 'gone', 'apps'], order: ['Note'] })).toEqual(['select', 'menu', 'route', 'apps', 'name', 'Note']);
    expect(shown({ fixed: [] })).toEqual(['select', 'menu', 'name', 'Note', 'apps', 'route']);
    expect(shown({ fixed: ['name', 'route'], hidden: ['route'] })).toEqual(['select', 'menu', 'name', 'Note', 'apps']);
    const all = arrangeColumns(COLUMNS, { fixed: ['apps', 'name', 'Note', 'route'] }, false);
    expect(all.map(c => [c.key, c.fixed])).toEqual([['select', false], ['menu', false], ['name', true], ['apps', true], ['Note', true], ['route', true]]);
  });

  it('fixes nothing but the title in the cards', () => {
    expect(shown({ fixed: ['route'] }, true)).toEqual(['select', 'menu', 'name', 'Note', 'apps', 'route']);
  });

  it('shows the title when what is saved would leave a table without columns', () => {
    expect(shown({ hidden: ['name', 'Note', 'apps', 'route'] })).toEqual(['select', 'menu', 'name']);
  });
});

describe('startLayout', () => {
  it('is empty for columns that ask for nothing', () => {
    expect([startLayout([NAME, NOTE, MENU], false), startLayout([NAME, NOTE, MENU], true)]).toEqual([{}, {}]);
  });

  it('names the wrapped, frozen and hidden columns, each in its view', () => {
    const cols: SignalListColumn<Row>[] = [SELECT, NAME, { ...NOTE, wrap: true }, { ...APPS, frozen: true }, { ...ROUTE, hidden: 'both' }];
    expect(startLayout(cols, false)).toEqual({ wrap: ['Note'], fixed: ['name', 'apps'], hidden: ['route'] });
    expect(startLayout(cols, true)).toEqual({ hidden: ['route'] });
    expect(startLayout([NAME, { ...NOTE, hidden: 'card' }], false)).toEqual({});
  });
});

describe('columnAlign', () => {
  const VERTICAL = { contentVertical: 'top', headerVertical: 'bottom' };

  it('starts left, a numeric column with its heading on the right', () => {
    expect(columnAlign(NAME, undefined)).toEqual({ content: 'left', header: 'left', ...VERTICAL });
    expect(columnAlign({ ...APPS, align: 'numeric' }, undefined)).toEqual({ content: 'numeric', header: 'right', ...VERTICAL });
    expect(columnAlign({ ...APPS, align: 'center' }, undefined)).toEqual({ content: 'center', header: 'center', ...VERTICAL });
    expect(columnAlign({ ...APPS, align: 'numeric', headerAlign: 'left' }, undefined)).toEqual({ content: 'numeric', header: 'left', ...VERTICAL });
  });

  it('starts at the top, the heading at the bottom, unless the list says otherwise', () => {
    expect(columnAlign({ ...NAME, verticalAlign: 'middle' }, undefined)).toEqual({ content: 'left', header: 'left', contentVertical: 'middle', headerVertical: 'bottom' });
    expect(columnAlign({ ...NAME, headerVerticalAlign: 'top' }, undefined)).toEqual({ content: 'left', header: 'left', contentVertical: 'top', headerVertical: 'top' });
  });

  it('moves only the part that was changed', () => {
    expect(columnAlign({ ...APPS, align: 'numeric' }, { apps: { content: 'left' } })).toEqual({ content: 'left', header: 'right', ...VERTICAL });
    expect(columnAlign(NAME, { name: { content: 'right' } })).toEqual({ content: 'right', header: 'left', ...VERTICAL });
    expect(columnAlign({ ...NAME, verticalAlign: 'middle' }, { name: { headerVertical: 'middle' } })).toEqual({ content: 'left', header: 'left', contentVertical: 'middle', headerVertical: 'middle' });
    expect(columnAlign(NAME, { name: { contentVertical: 'bottom' } })).toEqual({ content: 'left', header: 'left', contentVertical: 'bottom', headerVertical: 'bottom' });
  });

  it('ignores what it does not know', () => {
    const unknown = { content: 'diagonal', header: 'numeric', contentVertical: 'left', headerVertical: 'baseline' };
    for (const saved of [{ apps: unknown }, { apps: null }, 'x', null]) {
      expect(columnAlign(APPS, saved as never)).toEqual({ content: 'left', header: 'left', ...VERTICAL });
    }
    expect(columnAlign(APPS, { apps: { ...unknown, content: 'right' } } as never)).toEqual({ content: 'right', header: 'left', ...VERTICAL });
  });
});

describe('pinColumns', () => {
  const cols = (fixed: number, ...widths: number[]) => widths.map((width, i) => ({ key: 'abcd'[i], width, fixed: i < fixed }));

  it('puts the fixed columns side by side, and says which others have no room', () => {
    expect(pinColumns(cols(2, 100, 150.5, 200, 249), 500)).toEqual({ left: { a: 0, b: 100 }, width: 250.5, last: 'b', full: [] });
    expect(pinColumns(cols(2, 100, 150, 251, 250), 500)).toEqual({ left: { a: 0, b: 100 }, width: 250, last: 'b', full: ['c'] });
  });

  it('lets those scroll that no longer fit, and then has room for no other', () => {
    expect(pinColumns(cols(3, 100, 150, 100, 10), 300)).toEqual({ left: { a: 0, b: 100 }, width: 250, last: 'b', full: ['d'] });
  });

  it('keeps one however wide it is, or none', () => {
    expect(pinColumns(cols(1, 400, 10), 300)).toEqual({ left: { a: 0 }, width: 400, last: 'a', full: ['b'] });
    expect(pinColumns(cols(0, 100, 301), 300)).toEqual({ left: {}, width: 0, last: null, full: ['b'] });
  });
});

@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config()" />`,
})
class Host {
  readonly sort = signal<SignalListSort>({ field: 'name', direction: 'asc' });
  readonly viewMode = signal<SignalListViewMode>('table');
  readonly columns = signal<SignalListColumnState>({});
  readonly totals = signal<SignalListTotals | undefined>(undefined);
  readonly config = signal<SignalListConfig<Row>>({
    pagedItems: signal([{ name: 'one', apps: 2, note: 'a', route: 'r1' }, { name: 'two', apps: 3, note: 'b', route: 'r2' }]),
    totalFilteredResults: signal(2),
    totalPages: signal(1),
    pageIndex: signal(0),
    pageSize: signal(10),
    isAnyLoading: signal(false),
    errorsByCnsi: signal(new Map<string, unknown>()),
    columns: [NAME, NOTE, APPS, ROUTE],
    getRowKey: r => r.name,
    sort: this.sort,
    multiSort: true,
    viewMode: this.viewMode,
    totals: this.totals,
    columnState: this.columns,
  });
}

describe('SignalListComponent columns', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let root: HTMLElement;

  const one = <E extends HTMLElement = HTMLButtonElement>(test: string, within: ParentNode = root) =>
    within.querySelector<E>(`[data-test="${test}"]`)!;
  const headers = () => Array.from(root.querySelectorAll<HTMLElement>('thead th[data-key]'));
  const keys = () => headers().map(h => h.dataset['key']);
  const th = (key: string) => headers().find(h => h.dataset['key'] === key)!;
  const cells = (row: Element) => Array.from(row.children).map(c => c.firstChild!.parentElement!.textContent!.replace(/(Next|Back to).*/s, '').trim());
  const rowTexts = () => cells(one('row'));
  const cardLabels = () => Array.from(one('card').querySelectorAll('app-abbr-text')).map(l => l.textContent!.trim());
  const named = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const tick = (key: string) => one<HTMLInputElement>('column-show', panelRow(key));
  const panelRow = (key: string) => root.querySelector<HTMLElement>(`[data-test="column-row"][data-row="${key}"]`)!;
  const isOff = (b: HTMLButtonElement) => !b.disabled && b.getAttribute('aria-disabled') === 'true';
  const said = () => one<HTMLElement>('column-status').textContent!.trim();
  const click = async (el: HTMLElement, init: MouseEventInit = {}) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    await fixture.whenStable();
  };
  const open = () => click(one('columns-toggle'));
  const pointer = (type: string, target: EventTarget, x: number, y = 5, init: PointerEventInit = {}) => {
    const ev = new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1, ...init });
    target.dispatchEvent(ev);
    return ev;
  };
  const box = (left: number, top: number, width: number, height: number) =>
    () => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  // happy-dom lays nothing out: 100 px for each header, side by side.
  const layOut = () => headers().forEach((h, i) => { h.getBoundingClientRect = box(i * 100, 0, 100, 30); });
  const table = () => root.querySelector('table')!;
  const cols = () => Array.from(root.querySelectorAll<HTMLElement>('col')).map(c => c.style.width);

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    root = fixture.nativeElement;
    document.body.appendChild(root);
    await fixture.whenStable();
  });
  afterEach(() => root.remove());

  it('are as the list came until they are changed, and other lists have none of it', async () => {
    expect(keys()).toEqual(['name', 'Note', 'apps', 'route']);
    expect(rowTexts()).toEqual(['one', 'a', '2', 'r1']);
    expect(table().classList.contains('min-w-full')).toBe(true);
    expect(table().style.width).toBe('');
    expect(cols()).toEqual(['12rem', '', '5rem', '']);

    host.config.update(({ columnState: _none, ...c }) => c);
    await fixture.whenStable();
    expect(root.querySelectorAll('[data-test="columns-toggle"], [data-test="column-status"], [data-test="resize-grip"], [data-key]')).toHaveLength(0);
    expect(root.querySelector('thead th button')!.hasAttribute('aria-describedby')).toBe(false);
    expect(table().outerHTML).not.toMatch(/sticky z-\[1\]|left:/);
  });

  it('keep an order and what is hidden for each view apart', async () => {
    host.columns.set({ table: { order: ['route', 'apps', 'Note'], hidden: ['apps'] }, card: { hidden: ['route'] } });
    await fixture.whenStable();
    expect(keys()).toEqual(['name', 'route', 'Note']);
    expect(rowTexts()).toEqual(['one', 'r1', 'a']);
    expect(root.querySelectorAll('col')).toHaveLength(3);
    expect(one('columns-toggle').textContent!.trim()).toBe('Columns (1 hidden)');
    // The choice at the end of a row stays in the last column shown.
    expect(one('row').lastElementChild!.querySelector('app-group-choice')).not.toBeNull();

    host.viewMode.set('card');
    await fixture.whenStable();
    expect(cardLabels()).toEqual(['Note', 'Apps']);
    host.columns.set({ card: { hidden: ['name', 'Note', 'apps', 'route'] } });
    await fixture.whenStable();
    expect(one('card').textContent).toContain('one');
    expect(cardLabels()).toEqual([]);
  });

  it('name the row by its title while that is hidden', async () => {
    host.config.update(c => ({ ...c, columns: [...c.columns, MENU] }));
    host.columns.set({ table: { hidden: ['name'] } });
    await fixture.whenStable();
    expect(keys()).toEqual(['Note', 'apps', 'route']);
    expect(one('row-actions').getAttribute('aria-label')).toBe('Actions for one');
  });

  describe('totals', () => {
    const totalCells = () => Array.from(one<HTMLElement>('totals-row').children).map(c => [c.tagName, c.textContent!.replace(/\s+/g, ' ').trim()]);

    it('follow their columns, and the label goes to the first column shown', async () => {
      host.totals.set({ label: 'Total', values: { apps: '5', Note: '7' } });
      host.columns.set({ table: { order: ['apps', 'route', 'Note'] } });
      await fixture.whenStable();
      expect(totalCells()).toEqual([['TH', 'Total'], ['TD', '5'], ['TD', ''], ['TD', '7']]);

      host.columns.set({ table: { order: ['apps', 'route', 'Note'], hidden: ['name'] } });
      await fixture.whenStable();
      expect(totalCells()).toEqual([['TH', 'Total 5'], ['TD', ''], ['TD', '7']]);
    });

    it('leave out what the cards do not show', async () => {
      host.totals.set({ label: 'Total', values: { apps: '5', Note: '7' } });
      host.viewMode.set('card');
      host.columns.set({ card: { order: ['apps'] } });
      await fixture.whenStable();
      expect(one<HTMLElement>('totals-line').textContent!.trim()).toBe('Total: Apps 5, Note 7');
      host.columns.set({ card: { hidden: ['apps'] } });
      await fixture.whenStable();
      expect(one<HTMLElement>('totals-line').textContent!.trim()).toBe('Total: Note 7');
    });
  });

  it('are offered for sorting while hidden, and say so', async () => {
    host.columns.set({ table: { order: ['route'], hidden: ['route'] } });
    await fixture.whenStable();
    await click(one('sort-options-toggle'));
    await click(one('sort-pick'));
    const choices = Array.from(root.querySelectorAll<HTMLElement>('[data-test="sort-pick-column"]'));
    expect(choices.map(b => b.textContent!.trim())).toEqual(['Route (hidden)', 'Apps']);
    await click(choices[0]);
    expect(host.sort().field).toBe('route');
  });

  describe('panel', () => {
    it('lists every column in order, the title first and alone in view', async () => {
      host.columns.set({ table: { order: ['route'], hidden: ['apps'] } });
      host.config.update(c => ({ ...c, columns: [SELECT, ...c.columns, MENU] }));
      await fixture.whenStable();
      expect(one('columns-toggle').getAttribute('aria-expanded')).toBe('false');
      await open();
      expect(one('columns-toggle').getAttribute('aria-expanded')).toBe('true');
      expect(one('columns-panel').id).toBe(one('columns-toggle').getAttribute('aria-controls'));
      const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-test="column-row"]'));
      expect(rows.map(r => r.querySelector('label')!.textContent!.trim())).toEqual(['Name', 'Route', 'Note', 'Apps']);
      expect([one<HTMLElement>('columns-fixed'), one<HTMLElement>('columns-scrolling')].map(g => g.childElementCount)).toEqual([1, 3]);
      expect(rows.map(r => r.querySelector('input')!.checked)).toEqual([true, true, true, false]);
      expect(named('Move Name later')).toBeNull();
      // The name has the word on the button (SC 2.5.3), which is what it does; the heading of its group is the state.
      expect([named('Unfreeze Name'), named('Freeze Route')].map(b => [b.textContent!.trim(), b.hasAttribute('aria-pressed')])).toEqual([['Unfreeze', false], ['Freeze', false]]);
      expect([named('Unfreeze Name').parentElement, named('Freeze Route').parentElement]).toEqual([named('Make Name wider').parentElement, named('Make Route wider').parentElement]);
      expect([named('Move Route earlier'), named('Move Apps later')].map(isOff)).toEqual([true, true]);
      // A hidden column has no width to change.
      expect(named('Make Apps wider')).toBeNull();
      expect(named('Make Name wider')).not.toBeNull();
    });

    it('hides and shows a column, and keeps the last one', async () => {
      await open();
      await click(tick('apps'));
      expect(host.columns()).toEqual({ table: { hidden: ['apps'] } });
      expect(keys()).toEqual(['name', 'Note', 'route']);
      expect(said()).toBe('Apps hidden');
      await click(tick('apps'));
      expect(keys()).toEqual(['name', 'Note', 'apps', 'route']);
      expect(said()).toBe('Apps shown');

      for (const key of ['name', 'Note', 'apps']) await click(tick(key));
      expect(keys()).toEqual(['route']);
      expect(tick('route').disabled).toBe(true);
      expect(tick('name').disabled).toBe(false);
    });

    it('moves a column with buttons that keep focus', async () => {
      await open();
      named('Move Route earlier').focus();
      await click(named('Move Route earlier'));
      expect(keys()).toEqual(['name', 'Note', 'route', 'apps']);
      expect(said()).toBe('Route moved to column 3 of 4');
      expect(document.activeElement).toBe(named('Move Route earlier'));
      await click(named('Move Route earlier'));
      await click(named('Move Route earlier'));
      expect(keys()).toEqual(['name', 'route', 'Note', 'apps']);
      expect(document.activeElement).toBe(named('Move Route earlier'));
      await click(named('Move Route later'));
      expect(keys()).toEqual(['name', 'Note', 'route', 'apps']);
    });

    it('drags a row by the mouse anywhere, by touch on its dots only', async () => {
      await open();
      const rowKeys = () => Array.from(root.querySelectorAll<HTMLElement>('[data-test="column-row"]')).map(r => r.dataset['row']);
      const lay = () => root.querySelectorAll<HTMLElement>('[data-test="column-row"]').forEach((r, i) => { r.getBoundingClientRect = box(0, i * 30, 300, 30); });
      const drag = async (from: Element, y: number, init: PointerEventInit = {}) => {
        lay();
        pointer('pointerdown', from, 10, 100, init);
        pointer('pointermove', document, 10, y, init);
        pointer('pointerup', document, 10, y, init);
        await fixture.whenStable();
      };
      await drag(panelRow('route').querySelector('label')!, 35);
      expect(rowKeys()).toEqual(['name', 'route', 'Note', 'apps']);
      expect(one('columns-panel')).not.toBeNull();

      await drag(panelRow('route').querySelector('label')!, 119, { pointerType: 'touch' });
      expect(rowKeys()).toEqual(['name', 'route', 'Note', 'apps']);
      await drag(one('column-handle', panelRow('route')), 119, { pointerType: 'touch' });
      expect(rowKeys()).toEqual(['name', 'Note', 'apps', 'route']);
      // The title is no place to drop on: it is always first.
      await drag(panelRow('route'), 0);
      expect(rowKeys()).toEqual(['name', 'route', 'Note', 'apps']);
      await drag(named('Move Route later'), 119);
      expect(rowKeys()).toEqual(['name', 'route', 'Note', 'apps']);
    });

    it('for the cards has no widths and a title that stays', async () => {
      host.viewMode.set('card');
      await fixture.whenStable();
      await open();
      expect(panelRow('name').textContent).toContain('Name (card title)');
      expect(tick('name').disabled).toBe(true);
      expect(named('Make Note wider')).toBeNull();
      expect(one('column-fix')).toBeNull();
      for (const key of ['Note', 'apps', 'route']) await click(tick(key));
      expect(host.columns()).toEqual({ card: { hidden: ['Note', 'apps', 'route'] } });
    });

    it('resets the view one is in, and the other when ticked', async () => {
      const both = { table: { hidden: ['apps'], widths: { name: 90 } }, card: { order: ['route'] } };
      host.columns.set(both);
      await fixture.whenStable();
      await open();
      expect(one('columns-reset').textContent!.trim()).toBe('Reset table columns');
      await click(one('columns-reset'));
      expect(host.columns()).toEqual({ card: both.card });
      expect(said()).toBe('Table columns reset');

      host.viewMode.set('card');
      host.columns.set(both);
      await fixture.whenStable();
      expect(one('columns-reset').textContent!.trim()).toBe('Reset card columns');
      const also = () => one<HTMLInputElement>('columns-reset-both');
      expect(also().parentElement!.textContent!.trim()).toBe('Also reset table');
      await click(also());
      // The tick is for one time: closed and opened, it is off again.
      await open();
      await open();
      expect(also().checked).toBe(false);
      await click(also());
      await click(one('columns-reset'));
      expect(host.columns()).toEqual({});
      expect(said()).toBe('Table and card columns reset');
      expect(also().checked).toBe(false);
    });

    it('has no other view to reset in a list without one', async () => {
      host.config.update(c => ({ ...c, viewMode: undefined }));
      await fixture.whenStable();
      await open();
      expect(one('columns-reset-both')).toBeNull();
    });

    it('closes on Escape and when focus leaves it', async () => {
      await open();
      tick('apps').focus();
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await fixture.whenStable();
      expect(one('columns-panel')).toBeNull();
      expect(document.activeElement).toBe(one('columns-toggle'));
      await open();
      th('apps').querySelector('button')!.focus();
      await fixture.whenStable();
      expect(one('columns-panel')).toBeNull();
    });
  });

  describe('fixed', () => {
    // As laid out: 100 px a column in a list of the width.
    const layOutIn = async (width: number) => {
      layOut();
      Object.defineProperty(one('scroll-body'), 'clientWidth', { value: width, configurable: true });
      one('scroll-body')!.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
    };
    const lefts = (row: Element) => Array.from(row.children).map(c => (c as HTMLElement).classList.contains('sticky') ? (c as HTMLElement).style.left : '-');
    const allLefts = () => [root.querySelector('thead tr')!, one('row')!, one('totals-row')!].map(lefts);

    beforeEach(async () => {
      host.totals.set({ label: 'Total', values: { apps: '5' } });
      await layOutIn(800);
    });

    it('is the title until another is, in the header, the rows and the totals', async () => {
      expect(allLefts()).toEqual(Array(3).fill(['0px', '-', '-', '-']));
      await open();
      named('Freeze Apps').focus();
      await click(named('Freeze Apps'));
      expect(host.columns()).toEqual({ table: { fixed: ['name', 'apps'] } });
      expect(keys()).toEqual(['name', 'apps', 'Note', 'route']);
      expect(said()).toBe('Apps stays in view');
      expect(document.activeElement).toBe(named('Unfreeze Apps'));
      await layOutIn(800);
      expect(allLefts()).toEqual(Array(3).fill(['0px', '100px', '-', '-']));
      // What gets focus scrolls clear of both.
      expect(one<HTMLElement>('scroll-body').style.scrollPaddingLeft).toBe('200px');
    });

    it('a released column goes first among the others, the title too', async () => {
      host.columns.set({ table: { fixed: ['name', 'route'] } });
      await fixture.whenStable();
      await open();
      await click(named('Unfreeze Route'));
      expect(host.columns()).toEqual({ table: { fixed: ['name'], order: ['route', 'Note', 'apps'] } });
      expect(said()).toBe('Route scrolls sideways');
      await click(named('Unfreeze Name'));
      expect(keys()).toEqual(['name', 'route', 'Note', 'apps']);
      await layOutIn(800);
      expect(allLefts()).toEqual(Array(3).fill(['-', '-', '-', '-']));
      expect(one<HTMLElement>('columns-fixed').textContent!.trim()).toBe('None');
      await click(named('Freeze Name'));
      expect(host.columns().table!.fixed).toEqual(['name']);
    });

    it('move within their group, by button, row and header', async () => {
      host.columns.set({ table: { fixed: ['name', 'route', 'apps'] } });
      await fixture.whenStable();
      await open();
      expect([named('Move Route earlier'), named('Move Apps later'), named('Move Note earlier'), named('Move Note later')].map(isOff)).toEqual([true, true, true, true]);
      await click(named('Move Apps earlier'));
      expect(host.columns()).toEqual({ table: { fixed: ['name', 'apps', 'route'] } });
      expect(said()).toBe('Apps moved to column 2 of 4');

      layOut();
      pointer('pointerdown', th('apps'), 110);
      pointer('pointermove', document, 390);
      pointer('pointerup', document, 390);
      await fixture.whenStable();
      expect(keys()).toEqual(['name', 'route', 'apps', 'Note']);
    });

    it('take up half the list at most: Freeze is off beyond that, and says why', async () => {
      await layOutIn(380);
      await open();
      expect([named('Unfreeze Name'), named('Freeze Apps')].map(isOff)).toEqual([false, true]);
      const why = document.getElementById(named('Freeze Apps').getAttribute('aria-describedby')!)!;
      expect(why.textContent).toBe('Frozen columns can take up half the list. Freeze is off for a column that would take more.');
      await click(named('Freeze Apps'));
      expect(host.columns()).toEqual({});
      await layOutIn(400);
      expect(isOff(named('Freeze Apps'))).toBe(false);
      expect(one('columns-note')).toBeNull();
    });

    it('scroll from the last on while the list is too narrow for them all, and come back', async () => {
      host.columns.set({ table: { fixed: ['name', 'apps', 'route'] } });
      await fixture.whenStable();
      await layOutIn(500);
      expect(allLefts()[0]).toEqual(['0px', '100px', '-', '-']);
      await layOutIn(600);
      expect(allLefts()[0]).toEqual(['0px', '100px', '200px', '-']);
    });

    it('are none in a narrow window', async () => {
      vi.stubGlobal('innerWidth', 600);
      await layOutIn(600);
      expect(allLefts()[0]).toEqual(['-', '-', '-', '-']);
      await open();
      expect([named('Unfreeze Name'), named('Freeze Apps')].map(isOff)).toEqual([false, true]);
      expect(one<HTMLElement>('columns-note').textContent).toBe('In a narrow window every column scrolls.');
      vi.unstubAllGlobals();
    });

    it('go back to the title with Reset', async () => {
      host.columns.set({ table: { fixed: ['route'] } });
      await fixture.whenStable();
      await open();
      await click(one('columns-reset'));
      expect(keys()).toEqual(['name', 'Note', 'apps', 'route']);
    });
  });

  describe('headers', () => {
    it('drag to a new place, and the click that ends the drag does not sort', async () => {
      layOut();
      const button = th('route').querySelector('button')!;
      pointer('pointerdown', button, 350);
      pointer('pointermove', document, 347);
      expect(document.querySelector('[data-test="drag-ghost"]')).toBeNull();
      pointer('pointermove', document, 110);
      expect(document.querySelector('[data-test="drag-ghost"]')!.textContent).toBe('Route');
      pointer('pointerup', document, 110);
      await click(button, { detail: 1 });
      expect(document.querySelector('[data-test="drag-ghost"], [data-test="drag-place"]')).toBeNull();
      expect(keys()).toEqual(['name', 'route', 'Note', 'apps']);
      expect(host.sort().field).toBe('name');
      // Only that one.
      await click(button, { detail: 1 });
      expect(host.sort().field).toBe('route');
    });

    it('a press without a drag sorts', async () => {
      layOut();
      const button = th('route').querySelector('button')!;
      pointer('pointerdown', button, 350);
      pointer('pointerup', document, 351);
      await click(button, { detail: 1 });
      expect(host.sort().field).toBe('route');
      expect(host.columns()).toEqual({});
    });

    it('Escape cancels a drag; the title, touch and other buttons do not drag', async () => {
      layOut();
      pointer('pointerdown', th('route'), 350);
      pointer('pointermove', document, 110);
      let reachedDocument = false;
      const listener = () => { reachedDocument = true; };
      document.addEventListener('keydown', listener);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      document.removeEventListener('keydown', listener);
      expect(reachedDocument).toBe(false);
      pointer('pointerup', document, 110);

      for (const [key, init] of [['name', {}], ['route', { pointerType: 'touch' }], ['route', { button: 2 }]] as const) {
        pointer('pointerdown', th(key), key === 'name' ? 50 : 350, 5, init);
        pointer('pointermove', document, 210);
        expect(document.querySelector('[data-test="drag-ghost"]')).toBeNull();
        pointer('pointerup', document, 210);
      }
      await fixture.whenStable();
      expect(keys()).toEqual(['name', 'Note', 'apps', 'route']);
      expect(host.columns()).toEqual({});
    });

    it('say that Columns can change them, on keyboard focus too', async () => {
      const button = th('apps').querySelector('button')!;
      const text = 'The Columns button can move, hide, freeze, wrap, align or size this column.';
      expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toBe(text);
      expect(document.getElementById(th('name').querySelector('button')!.getAttribute('aria-describedby')!)!.textContent)
        .toBe('The Columns button can hide, freeze, wrap, align or size this column.');

      vi.spyOn(button, 'matches').mockReturnValue(true); // :focus-visible
      button.focus();
      await fixture.whenStable();
      expect(one<HTMLElement>('column-hint').textContent!.trim()).toBe(text);
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await fixture.whenStable();
      expect(one('column-hint')).toBeNull();
      expect(document.activeElement).toBe(button);
    });

    it('keep their hint beside them when the table scrolls, until they are out of it', async () => {
      const button = th('apps').querySelector('button')!;
      const at = (left: number) => vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 0, 80, 20));
      vi.spyOn(one<HTMLElement>('scroll-body'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300));
      vi.spyOn(button, 'matches').mockReturnValue(true); // :focus-visible
      at(500);
      button.focus();
      // The browser scrolls a header that gets focus into view.
      at(300);
      one('scroll-body')!.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(one<HTMLElement>('column-hint').style.left).toBe('300px');
      at(-90);
      one('scroll-body')!.dispatchEvent(new Event('scroll'));
      await fixture.whenStable();
      expect(one('column-hint')).toBeNull();
    });
  });

  describe('start values', () => {
    const wrapped = () => headers().map(h => h.dataset['key']).filter((_, i) => one('row').querySelectorAll('td')[i].classList.contains('wrap-break-word'));
    const START: SignalListColumn<Row>[] = [NAME, { ...NOTE, wrap: true }, { ...APPS, frozen: true }, { ...ROUTE, hidden: 'table' }];
    const list = async (columns: SignalListColumn<Row>[]) => {
      host.config.update(c => ({ ...c, columns }));
      await fixture.whenStable();
    };

    it('are how the list first shows, and nothing is saved', async () => {
      await list(START);
      expect([keys(), wrapped(), host.columns()]).toEqual([['name', 'apps', 'Note'], ['Note'], {}]);
    });

    it('give way to what a person saved, an empty list too', async () => {
      host.columns.set({ table: { wrap: [], hidden: [], fixed: ['name'] } });
      await list(START);
      expect([keys(), wrapped()]).toEqual([['name', 'Note', 'apps', 'route'], []]);
    });

    it('keep the other columns when one is changed', async () => {
      await list([NAME, { ...NOTE, wrap: true }, APPS, { ...ROUTE, wrap: true }]);
      await open();
      await click(one('column-wrap', panelRow('Note')));
      expect([host.columns(), wrapped()]).toEqual([{ table: { wrap: ['route'] } }, ['route']]);
    });

    it('come back with Reset', async () => {
      await list(START);
      await open();
      await click(tick('route'));
      expect(keys()).toEqual(['name', 'apps', 'Note', 'route']);
      await click(one('columns-reset'));
      expect([keys(), host.columns()]).toEqual([['name', 'apps', 'Note'], {}]);
    });

    it('hide or freeze nothing in a list without the panel, but wrap', async () => {
      host.config.update(({ columnState: _none, ...c }) => ({ ...c, columns: START }));
      await fixture.whenStable();
      expect(Array.from(root.querySelectorAll('thead th app-abbr-text')).map(h => h.textContent!.trim())).toEqual(['Name', 'Note', 'Apps', 'Route']);
      expect(Array.from(one('row').querySelectorAll('td')).map(td => td.classList.contains('wrap-break-word'))).toEqual([false, true, false, false]);
    });
  });

  describe('alignment', () => {
    const ALIGNS = ['left', 'center', 'right', 'numeric'] as const;
    const alignClasses = (el: Element) => Array.from(el.classList).filter(c => /^(text-(left|center|right)|tabular-nums)$/.test(c)).sort();
    const apps = async (col: Partial<SignalListColumn<Row>>) => {
      host.config.update(c => ({ ...c, columns: [NAME, { ...APPS, ...col }, ROUTE] }));
      await fixture.whenStable();
    };
    const appsCell = () => one('row').querySelectorAll('td')[1];

    it('puts a class on the cells, the total and the heading', async () => {
      host.totals.set({ label: 'Total', values: { apps: '5' } });
      for (const [align, classes] of [
        ['left', ['text-left']], ['center', ['text-center']], ['right', ['text-right']], ['numeric', ['tabular-nums', 'text-right']],
      ] as const) {
        await apps({ align, headerAlign: 'center' });
        const total = root.querySelectorAll('tfoot td, tfoot th')[1];
        expect([align, alignClasses(appsCell()), alignClasses(total)]).toEqual([align, classes, classes]);
        expect([appsCell(), total].map(c => c.hasAttribute('data-numeric'))).toEqual(align === 'numeric' ? [true, true] : [false, false]);
        expect(alignClasses(th('apps'))).toEqual(['text-center']);
      }
      expect([alignClasses(th('name')), alignClasses(one('row').querySelector('td')!)]).toEqual([['text-left'], ['text-left']]);
    });

    const verticalClasses = (el: Element) => Array.from(el.classList).filter(c => /^align-/.test(c));

    it('puts a class on the cells, the total and the heading for the height too', async () => {
      host.totals.set({ label: 'Total', values: { apps: '5' } });
      const seen = () => [appsCell(), root.querySelectorAll('tfoot td, tfoot th')[1], th('apps')].map(verticalClasses);
      await apps({});
      expect(seen()).toEqual([['align-top'], ['align-top'], ['align-bottom']]);
      for (const verticalAlign of ['top', 'middle', 'bottom'] as const) {
        await apps({ verticalAlign, headerVerticalAlign: 'middle' });
        expect(seen()).toEqual([[`align-${verticalAlign}`], [`align-${verticalAlign}`], ['align-middle']]);
      }
      // The label of the totals stands in the first column.
      host.config.update(c => ({ ...c, columns: [{ ...NAME, verticalAlign: 'bottom' }, APPS] }));
      await fixture.whenStable();
      expect(verticalClasses(root.querySelector('tfoot th')!)).toEqual(['align-bottom']);
    });

    it('puts the headings of the choice and the menu at the bottom, and leaves their cells at the top', async () => {
      host.config.update(c => ({ ...c, columns: [SELECT, NAME, MENU] }));
      await fixture.whenStable();
      expect(Array.from(root.querySelectorAll('thead th')).map(verticalClasses)).toEqual([['align-bottom'], ['align-bottom'], ['align-bottom']]);
      expect(Array.from(one('row').querySelectorAll('td')).map(verticalClasses)).toEqual([['align-top'], ['align-top'], ['align-top']]);
    });

    it('puts the sort icon before the text of a right-aligned heading, for the eye only', async () => {
      const seen = [];
      for (const headerAlign of ['left', 'center', 'right'] as const) {
        await apps({ headerAlign });
        const button = th('apps').querySelector('button')!;
        // Its text, not the icon, is what stays on one line with the other headings.
        const onLine = ['self-baseline', 'leading-6'].every(c => button.firstElementChild!.classList.contains(c));
        seen.push([button.classList.contains('flex-row-reverse'), onLine, button.textContent!.trim()]);
      }
      expect(seen).toEqual([[false, false, seen[0][2]], [false, false, seen[0][2]], [true, true, seen[0][2]]]);
    });

    it('reaches a button in a cell, and what opens the rest of a compound cell', async () => {
      await apps({ align: 'right', open: () => undefined });
      const button = one('cell-open', appsCell());
      expect([alignClasses(button), button.classList.contains('[text-align:inherit]')]).toEqual([[], true]);

      const seen = [];
      for (const align of ALIGNS) {
        await apps({ align, kind: 'compound', maxVisible: 1, compound: () => [{ text: 'a' }, { text: 'b' }] });
        seen.push(Array.from(one('compound-expand', appsCell()).classList).find(c => c.startsWith('self-')));
      }
      expect(seen).toEqual(['self-start', 'self-center', 'self-end', 'self-end']);
    });

    it('goes by what a person saved, in the table only', async () => {
      host.columns.set({ table: { align: { apps: { content: 'center' } } } });
      await apps({ align: 'numeric' });
      expect([alignClasses(appsCell()), alignClasses(th('apps'))]).toEqual([['text-center'], ['text-right']]);

      host.viewMode.set('card');
      await fixture.whenStable();
      const card = one('card').outerHTML;
      await apps({ align: undefined, verticalAlign: 'middle', headerVerticalAlign: 'top' });
      expect(one('card').outerHTML).toBe(card);
    });

    it('works in a list without the panel', async () => {
      host.config.update(({ columnState: _none, ...c }) => ({ ...c, columns: [NAME, { ...APPS, align: 'numeric', verticalAlign: 'middle' }] }));
      await fixture.whenStable();
      expect(verticalClasses(appsCell())).toEqual(['align-middle']);
      expect([alignClasses(appsCell()), alignClasses(root.querySelectorAll('thead th')[1])]).toEqual([['tabular-nums', 'text-right'], ['text-right']]);
    });
  });

  // happy-dom lays nothing out: 8 px for each character, 16 px to the em.
  describe('numbers', () => {
    const rows = signal<Row[]>([]);
    let cellWidth = 500;
    let linkWidth = 0;
    // Safari measures a text up to a pixel wider or narrower by where it stands.
    let rounding = 0;
    const COUNT: SignalListColumn<Row> = { header: 'Count', key: 'count', align: 'numeric', render: r => r.note };
    const cellsOf = (within: string, at: number) =>
      Array.from(root.querySelectorAll<HTMLElement>(`${within} tr`)).map(tr => tr.children[at] as HTMLElement);
    const spaceOf = (cell: HTMLElement) => Math.round(parseFloat(/([\d.]+)em\)/.exec(cell.style.paddingRight)?.[1] ?? '0') * 16);
    const spaces = (at = 1) => cellsOf('tbody', at).map(spaceOf);
    // The list measures again when an observer says that its texts changed.
    const settle = async () => {
      await fixture.whenStable();
      await new Promise(resolve => setTimeout(resolve));
      await fixture.whenStable();
    };
    const show = async (texts: string[], columns = [NAME, COUNT, ROUTE]) => {
      rows.set(texts.map((note, i) => ({ name: `${note}-${i}`, apps: i, note, route: '' })));
      host.config.update(c => ({ ...c, pagedItems: rows, columns }));
      await settle();
    };

    beforeEach(() => {
      cellWidth = 500;
      linkWidth = 0;
      rounding = 0;
      // Space around a text takes no room, that within it does.
      const width = (range: Range) => {
        const length = (range.startOffset === 0 ? range.toString().trim() : range.toString().trimEnd()).length;
        return length * 8 + (range.startOffset > 0 && length > 0 ? rounding : 0);
      };
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this.matches('tbody a')) return box(0, 0, linkWidth, 20)();
        return box(0, 0, this.matches('td *, th *') ? this.textContent!.trim().length * 8 : cellWidth, 30)();
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) { return box(0, 0, width(this), 20)(); });
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
        // More than 20 characters go on a second line, in a wrapped column what does not fit beside the space.
        const cell = this.startContainer.parentElement!.closest<HTMLElement>('td, th')!;
        const line = cell.classList.contains('wrap-break-word') ? cellWidth - spaceOf(cell) : 160;
        return Array.from({ length: Math.ceil(width(this) / line) }, (_, i) => box(0, i * 20, 8, 20)()) as unknown as DOMRectList;
      });
    });
    afterEach(() => vi.restoreAllMocks());

    it('give a shorter rest the space it lacks', async () => {
      await show(['12 of 13', '0 of 4', '3 of 120']);
      expect(spaces()).toEqual([8, 16, 0]);
      expect(spaces(0)).toEqual([0, 0, 0]);
    });

    it('stay lined up when a value arrives later', async () => {
      const running = signal<Record<number, string>>({});
      const late: SignalListColumn<Row> = { ...COUNT, render: r => running()[r.apps] ?? r.note };
      await show(['— / 3', '2 / 30'], [NAME, late]);
      expect(spaces()).toEqual([8, 0]);
      running.set({ 0: '1 / 300' });
      await settle();
      expect(spaces()).toEqual([0, 8]);
    });

    it('leave nothing behind on the next page, nor when the column is no longer numeric', async () => {
      await show(['12 of 13', '4']);
      expect(spaces()).toEqual([0, 48]);
      await show(['1', '22']);
      expect(cellsOf('tbody', 1).map(c => c.style.paddingRight)).toEqual(['', '']);

      await show(['12 of 13', '4']);
      host.columns.set({ table: { align: { count: { content: 'left' } } } });
      await settle();
      expect(cellsOf('tbody', 1).map(c => c.style.paddingRight)).toEqual(['', '']);
    });

    it('give the room of a narrow column to the text first', async () => {
      cellWidth = 12;
      await show(['12 of 13', '4']);
      expect(spaces()).toEqual([0, 4]);
    });

    it.each([['cut off', []], ['wrapped', ['count']]])('leave the text its room when the column gets a little narrower, %s', async (_name, wrap) => {
      host.columns.set({ table: { wrap } });
      cellWidth = 78;
      await show(['999 of 4', '3 of 130']);
      expect(spaces()).toEqual([14, 0]);
      for (const width of [77, 76, 70]) {
        cellWidth = width;
        // The list sees one change, and measures once.
        one('row').append(document.createComment(''));
        await settle();
        expect([width, spaces()]).toEqual([width, [width - 64, 0]]);
      }
    });

    it('count what stands beside the text, such as the sign of a link', async () => {
      cellWidth = 90;
      await show(['999 of 4', '3 of 130'], [NAME, { ...COUNT, externalLink: () => 'https://x.test' }, ROUTE]);
      expect(spaces()).toEqual([16, 0]);
      linkWidth = 84;
      host.totals.set({ label: 'Total', values: { count: '5' } });
      await settle();
      expect(spaces()).toEqual([6, 0]);
    });

    it('take the value of the last column, not its hidden buttons', async () => {
      await show(['12 of 13', '0 of 4', '3 of 120'], [NAME, COUNT]);
      expect(one('row').children[1].querySelector('[data-row-choice]')).not.toBeNull();
      expect(spaces()).toEqual([8, 16, 0]);
    });

    it('take the value of a link and a button', async () => {
      await show(['12 of 13', '4'], [NAME, { ...COUNT, kind: 'link', link: () => ['/x'] }, { ...COUNT, key: 'open', open: () => undefined }]);
      expect([spaces(1), spaces(2)]).toEqual([[0, 48], [0, 48]]);
    });

    it('skip a text on more than one line', async () => {
      await show(['12 of 13', '4', '5 of those that were looked at']);
      expect(spaces()).toEqual([0, 48, 0]);
    });

    it('line the total up, without making room for it', async () => {
      host.totals.set({ label: 'Total', values: { count: '5 of 1200' } });
      await show(['12 of 13', '4']);
      expect([spaces(), cellsOf('tfoot', 1).map(spaceOf)]).toEqual([[0, 48], [0]]);
      host.totals.set({ label: 'Total', values: { count: '5' } });
      await settle();
      expect([spaces(), cellsOf('tfoot', 1).map(spaceOf)]).toEqual([[0, 48], [48]]);
    });

    it('are not measured in a column that lines up as it is', async () => {
      const measured = vi.mocked(Range.prototype.getBoundingClientRect);
      host.totals.set({ label: 'Total', values: { count: '5 of 1200' } });
      await show(['12', '4', 'Unlimited']);
      expect([measured.mock.calls.length, spaces()]).toEqual([0, [0, 0, 0]]);
      await show(['12', '4 of 5']);
      expect([measured.mock.calls.length > 0, spaces()]).toEqual([true, [40, 0]]);
    });

    it('line up a total that shares its cell with the label', async () => {
      host.columns.set({ table: { hidden: ['name'] } });
      host.totals.set({ label: 'Total, all rows', values: { count: '5' } });
      await show(['12 of 13', '4']);
      expect([spaces(0), cellsOf('tfoot', 0).map(spaceOf)]).toEqual([[0, 48], [48]]);
    });

    it('leave a cell alone whose space stays the same', async () => {
      host.totals.set({ label: 'Total', values: { count: '5' } });
      await show(['12 of 13', '4', '6']);
      const touched: Node[] = [];
      const seen = new MutationObserver(records => touched.push(...records.map(r => r.target)));
      seen.observe(table(), { attributes: true, attributeFilter: ['style'], subtree: true });
      host.totals.set({ label: 'Total', values: { count: '5 of 13' } });
      await settle();
      seen.disconnect();
      expect([spaces(), touched]).toEqual([[0, 48, 48], cellsOf('tfoot', 1)]);
    });

    it('do not move for a pixel of rounding, but do for more', async () => {
      host.totals.set({ label: 'Total', values: { count: '5' } });
      await show(['12 of 13', '4']);
      const measureWith = async (more: number) => {
        rounding = more;
        host.totals.set({ label: `Total ${more}`, values: { count: '5' } });
        await settle();
        return spaces();
      };
      expect([await measureWith(1), await measureWith(-1), await measureWith(2)]).toEqual([[0, 48], [0, 48], [0, 50]]);
    });

    it('are measured once for each text of a column', async () => {
      const measured = vi.mocked(Range.prototype.getClientRects);
      await show(['1 / 1', '1 / 1', '2 / 10', '1 / 1', '2 / 10']);
      expect(spaces()).toEqual([8, 8, 0, 8, 0]);
      measured.mockClear();
      host.totals.set({ label: 'Total', values: { count: '1 / 1' } });
      await settle();
      // The two texts, and the total, which is bold.
      expect(measured).toHaveBeenCalledTimes(3);
    });

    it('line versions up on their first number, whatever the language groups thousands with', async () => {
      // A comma groups thousands here, as a dot does in German.
      await show(['1,260', '10,2'], [NAME, COUNT, { ...COUNT, key: 'version', sorts: ['semver', 'natural'] }]);
      expect([spaces(1), spaces(2)]).toEqual([[16, 0], [0, 16]]);
    });

    it('leave the text of a cell whole', async () => {
      const content = () => cellsOf('tbody', 1).map(c => [c.textContent!, Array.from(c.childNodes).filter(n => n.nodeType === Node.TEXT_NODE).length]);
      await show(['12 of 13', '4'], [NAME, { ...COUNT, align: undefined }, ROUTE]);
      const plain = content();
      await show(['12 of 13', '4']);
      expect(spaces()).toEqual([0, 48]);
      expect(content()).toEqual(plain);
    });

    it('have their whole space when the column is fitted to its text', async () => {
      cellWidth = 12;
      await show(['12 of 13', '4']);
      let atFit: number[] = [];
      th('count').getBoundingClientRect = () => {
        if (table().style.width === 'max-content') atFit = spaces();
        return box(0, 0, table().style.width === 'max-content' ? 88 : 12, 30)();
      };
      await open();
      await click(one('column-fit', panelRow('count')));
      expect(atFit).toEqual([0, 48]);
      expect(host.columns().table!.widths!['count']).toBe(88);
      await settle();
      expect(spaces()).toEqual([0, 4]);
    });
  });

  describe('align', () => {
    const NUMBERS: SignalListColumn<Row>[] = [NAME, NOTE, { ...APPS, align: 'numeric' }, ROUTE];
    const button = (key: string) => one('column-align', panelRow(key));
    const lines = () => Array.from(root.querySelectorAll<HTMLElement>('app-signal-list-align'));
    const groups = () => Array.from(root.querySelectorAll<HTMLElement>('app-signal-list-align [role="radiogroup"]'));
    const radios = (group: HTMLElement) => Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    const nameOf = (radio: HTMLInputElement) => radio.closest('label')!.querySelector('.sr-only:not(input)')!.textContent!.trim();
    const chosen = () => groups().map(g => nameOf(radios(g).find(r => r.checked)!));
    /** 0 and 1: the content, across and up and down; 2 and 3: the heading. */
    const choose = async (part: 0 | 1 | 2 | 3, name: string) => {
      const radio = radios(groups()[part]).find(r => nameOf(r) === name)!;
      radio.checked = true;
      radio.dispatchEvent(new Event('change', { bubbles: true }));
      await fixture.whenStable();
    };
    const isRight = (el: Element) => el.classList.contains('text-right');

    beforeEach(async () => {
      host.config.update(c => ({ ...c, columns: NUMBERS }));
      await open();
    });

    it('opens its lines for one column at a time', async () => {
      expect([lines().length, button('Note').getAttribute('aria-expanded'), button('Note').getAttribute('aria-label')]).toEqual([0, 'false', 'Align Note']);
      await click(button('Note'));
      expect([lines().length, button('Note').getAttribute('aria-expanded')]).toEqual([1, 'true']);
      expect(root.querySelector(`[id="${button('Note').getAttribute('aria-controls')}"]`)).toBe(lines()[0]);
      expect(panelRow('Note').contains(lines()[0])).toBe(true);
      await click(button('apps'));
      expect([lines().length, panelRow('apps').contains(lines()[0]), button('Note').getAttribute('aria-expanded')]).toEqual([1, true, 'false']);
      // A closed one does not point at the lines of another.
      expect([button('Note'), button('apps')].map(b => b.hasAttribute('aria-controls'))).toEqual([false, true]);
      await click(button('apps'));
      expect(lines()).toHaveLength(0);

      await click(button('Note'));
      await open();
      await open();
      expect(lines()).toHaveLength(0);
    });

    it('offers icon radio buttons, a group for each part', async () => {
      await click(button('apps'));
      expect(groups().map(g => g.getAttribute('aria-label'))).toEqual(['Apps, content, horizontal', 'Apps, content, vertical', 'Apps, heading, horizontal', 'Apps, heading, vertical']);
      expect(groups().map(g => radios(g).map(nameOf))).toEqual([['Left', 'Center', 'Right', 'Numeric'], ['Top', 'Middle', 'Bottom'], ['Left', 'Center', 'Right'], ['Top', 'Middle', 'Bottom']]);
      expect(groups().map(g => Array.from(g.querySelectorAll('[aria-hidden="true"]')).map(i => i.textContent!.trim())))
        .toEqual([
          ['format_align_left', 'format_align_center', 'format_align_right', '123'], ['vertical_align_top', 'vertical_align_center', 'vertical_align_bottom'],
          ['format_align_left', 'format_align_center', 'format_align_right'], ['vertical_align_top', 'vertical_align_center', 'vertical_align_bottom'],
        ]);
      expect(Array.from(root.querySelectorAll<HTMLElement>('app-signal-list-align [data-test]')).map(r => r.dataset['test'])).toEqual([
        'align-content-left', 'align-content-center', 'align-content-right', 'align-content-numeric', 'align-content-top', 'align-content-middle', 'align-content-bottom',
        'align-heading-left', 'align-heading-center', 'align-heading-right', 'align-heading-top', 'align-heading-middle', 'align-heading-bottom',
      ]);
      expect(groups().map(g => Array.from(g.querySelectorAll('label')).map(l => l.title))).toEqual(groups().map(g => radios(g).map(nameOf)));
      // One tab stop each: the radio buttons of a group share a name of their own.
      const names = groups().map(g => new Set(radios(g).map(r => r.name)));
      expect([names.map(n => n.size), new Set(names.flatMap(n => [...n])).size]).toEqual([[1, 1, 1, 1], 4]);
      expect(chosen()).toEqual(['Numeric', 'Top', 'Right', 'Bottom']);
    });

    it('changes one part and leaves the others, without a message', async () => {
      await click(button('Note'));
      await choose(0, 'Numeric');
      expect(host.columns()).toEqual({ table: { align: { Note: { content: 'numeric' } } } });
      expect([chosen(), isRight(one('row').children[1]), isRight(th('Note'))]).toEqual([['Numeric', 'Top', 'Left', 'Bottom'], true, false]);
      await choose(2, 'Right');
      expect(host.columns()).toEqual({ table: { align: { Note: { content: 'numeric', header: 'right' } } } });
      expect([isRight(th('Note')), said()]).toEqual([true, '']);
      await choose(1, 'Middle');
      await choose(3, 'Top');
      expect(host.columns()).toEqual({ table: { align: { Note: { content: 'numeric', header: 'right', contentVertical: 'middle', headerVertical: 'top' } } } });
      expect([chosen(), one('row').children[1].classList.contains('align-middle'), th('Note').classList.contains('align-top'), said()])
        .toEqual([['Numeric', 'Middle', 'Right', 'Top'], true, true, '']);
    });

    it('keeps the other columns, and Reset goes back to the start of each', async () => {
      host.columns.set({ table: { align: { Note: { header: 'center' } } } });
      await fixture.whenStable();
      await click(button('apps'));
      await choose(0, 'Left');
      await choose(1, 'Bottom');
      expect(host.columns()).toEqual({ table: { align: { Note: { header: 'center' }, apps: { content: 'left', contentVertical: 'bottom' } } } });
      await click(one('columns-reset'));
      expect([host.columns(), chosen()]).toEqual([{}, ['Numeric', 'Top', 'Right', 'Bottom']]);
    });

    it('stays open while its column moves, and does not drag it', async () => {
      await click(button('Note'));
      await click(one('column-later', panelRow('Note')));
      expect(keys()).toEqual(['name', 'apps', 'Note', 'route']);
      expect(panelRow('Note').contains(lines()[0])).toBe(true);
      panelRow('apps').getBoundingClientRect = box(0, 0, 100, 20);
      panelRow('Note').getBoundingClientRect = box(0, 20, 100, 60);
      panelRow('route').getBoundingClientRect = box(0, 80, 100, 20);
      pointer('pointerdown', groups()[0].querySelector('label')!, 50, 50);
      pointer('pointermove', document, 50, 5);
      pointer('pointerup', document, 50, 5);
      await fixture.whenStable();
      expect(keys()).toEqual(['name', 'apps', 'Note', 'route']);
    });

    it('is not there for a hidden column, nor for the cards or statistics', async () => {
      await click(button('Note'));
      await click(tick('Note'));
      expect([button('Note'), lines().length, !!button('apps')]).toEqual([null, 0, true]);
      host.viewMode.set('card');
      await fixture.whenStable();
      expect(root.querySelectorAll('[data-test="column-align"]')).toHaveLength(0);
    });
  });

  describe('wrap', () => {
    const wrapOf = (key: string) => one('column-wrap', panelRow(key));
    /** Per column of the first row, whether something in it is cut off. */
    const cut = () => Array.from(one('row').querySelectorAll('td')).map(td => td.matches('.truncate') || !!td.querySelector('.truncate'));
    const wraps = () => Array.from(one('row').querySelectorAll('td')).map(td => td.classList.contains('wrap-break-word'));

    beforeEach(async () => {
      host.config.update(config => ({
        ...config,
        columns: [
          NAME, NOTE,
          { header: 'State', kind: 'dot', render: r => r.note, pillColor: () => 'success' },
          { header: 'Open', render: r => r.note, open: () => undefined },
          { header: 'Both', kind: 'compound', render: r => r.note, compound: r => [{ text: r.note }, { text: r.route, link: ['/x'] }] },
        ],
      }));
      await fixture.whenStable();
    });

    it('is for one column, of whatever kind, and is said', async () => {
      expect([cut(), wraps()]).toEqual([[true, true, true, true, true], [false, false, false, false, false]]);
      await open();
      for (const [i, key] of ['name', 'Note', 'State', 'Open', 'Both'].entries()) {
        expect([wrapOf(key).textContent!.trim(), wrapOf(key).getAttribute('aria-label')]).toEqual(['Wrap', `Wrap ${key === 'name' ? 'Name' : key}`]);
        await click(wrapOf(key));
        expect(cut()).toEqual([0, 1, 2, 3, 4].map(n => n > i));
        expect(wraps()).toEqual([0, 1, 2, 3, 4].map(n => n <= i));
      }
      expect(host.columns()).toEqual({ table: { wrap: ['name', 'Note', 'State', 'Open', 'Both'] } });
      expect(said()).toBe('Both wraps');
    });

    // These boxes are as wide as their longest word, unless it can break anywhere.
    it('breaks a word too long for a pill, an external link or a state, and keeps their signs whole', async () => {
      host.config.update(config => ({
        ...config,
        columns: [
          NAME,
          { header: 'Pill', kind: 'pill', render: r => r.note, pillColor: () => 'danger' },
          { header: 'Site', render: r => r.note, externalLink: () => 'https://example.org' },
          { header: 'State', kind: 'dot', render: r => r.note, pillColor: () => 'success' },
        ],
      }));
      await fixture.whenStable();
      const boxes = () => Array.from(one('row').querySelectorAll('td')).slice(1).map(td => td.querySelector(':scope > a, :scope > span')!.classList.contains('wrap-anywhere'));
      expect(boxes()).toEqual([false, false, false]);
      host.columns.set({ table: { wrap: ['Pill', 'Site', 'State'] } });
      await fixture.whenStable();
      expect(boxes()).toEqual([true, true, true]);
      expect(one('row').querySelectorAll('.material-icons.shrink-0, .rounded-full.shrink-0')).toHaveLength(2);
    });

    const heading = (key: string) => th(key).querySelector<HTMLElement>('[data-heading]')!;
    /** Of a heading: on one line, and whether something in it is cut off. */
    const headingOf = (key: string) => [th(key).classList.contains('whitespace-nowrap'), th(key).classList.contains('whitespace-normal'), !!heading(key).querySelector('.truncate')];

    // Name sorts and Note does not.
    it('covers the heading, and leaves the others on one line', async () => {
      const before = ['name', 'Note', 'State'].map(headingOf);
      expect(before.map(([oneLine]) => oneLine)).toEqual([true, true, true]);
      const texts = headers().map(h => h.textContent);
      host.columns.set({ table: { wrap: ['Note', 'name'] } });
      await fixture.whenStable();
      expect(['name', 'Note'].map(headingOf)).toEqual([[false, true, false], [false, true, false]]);
      expect(headingOf('State')).toEqual(before[2]);
      expect(headers().map(h => h.textContent)).toEqual(texts);
      host.columns.set({});
      await fixture.whenStable();
      expect(['name', 'Note', 'State'].map(headingOf)).toEqual(before);
    });

    it('breaks a word of the heading that is wider than the column, and keeps every line at its side', async () => {
      host.columns.set({ table: { wrap: ['Note', 'name'] } });
      await fixture.whenStable();
      for (const key of ['name', 'Note']) {
        const text = heading(key).querySelector('app-abbr-text')!.closest('.wrap-break-word')!;
        expect([heading(key).contains(text), heading(key).classList.contains('max-w-full')]).toEqual([true, true]);
      }
      expect(heading('name').querySelector('.wrap-break-word')!.classList.contains('min-w-0')).toBe(true);
      expect(heading('name').classList.contains('[text-align:inherit]')).toBe(true);
    });

    it('covers the heading in a list without the panel too', async () => {
      host.config.update(({ columnState: _none, ...config }) => ({ ...config, columns: [NAME, { ...NOTE, wrap: true }] }));
      await fixture.whenStable();
      expect(Array.from(root.querySelectorAll('thead th')).map(h => h.classList.contains('whitespace-normal'))).toEqual([false, true]);
      // On one line and not cut off, a text that could shrink would run under the sort icon.
      expect(root.querySelector('thead button [class*="min-w-0"]')).toBeNull();
    });

    it('can be undone for the column, or for all of them with the columns', async () => {
      host.columns.set({ table: { wrap: ['name', 'Note'] } });
      await open();
      expect([wrapOf('Note').textContent!.trim(), wrapOf('Note').getAttribute('aria-label')]).toEqual(['Unwrap', 'Unwrap Note']);
      wrapOf('Note').focus();
      await click(wrapOf('Note'));
      expect([host.columns(), said()]).toEqual([{ table: { wrap: ['name'] } }, 'Note is on one line']);
      expect(document.activeElement).toBe(wrapOf('Note'));
      await click(one('columns-reset'));
      expect([host.columns(), wrapOf('name').textContent!.trim()]).toEqual([{}, 'Wrap']);
    });

    // The browser would else make the column as narrow as its longest word.
    it('keeps a column at least as wide as the list has it', async () => {
      const least = () => headers().map(h => h.style.minWidth);
      expect(least()).toEqual(['', '', '', '', '']);
      host.columns.set({ table: { wrap: ['name'] } });
      await fixture.whenStable();
      expect(least()).toEqual(['12rem', '', '', '', '']);
    });

    it('is not offered for a hidden column, nor for the cards, whose text always wraps', async () => {
      host.columns.set({ table: { hidden: ['Note'] } });
      await open();
      expect([wrapOf('Note'), !!wrapOf('State')]).toEqual([null, true]);
      host.viewMode.set('card');
      await fixture.whenStable();
      expect(root.querySelectorAll('[data-test="column-wrap"]')).toHaveLength(0);
    });
  });

  describe('widths', () => {
    const grip = (key: string) => one<HTMLElement>('resize-grip', th(key));

    it('drag from the edge: the others keep theirs, and it is saved on release', async () => {
      layOut();
      pointer('pointerdown', grip('Note'), 200);
      pointer('pointermove', document, 260);
      await fixture.whenStable();
      expect(cols()).toEqual(['100px', '160px', '100px', '100px']);
      expect(table().style.width).toBe('calc(460px)');
      expect(table().classList.contains('min-w-full')).toBe(false);
      expect(host.columns()).toEqual({});
      pointer('pointermove', document, 0);
      pointer('pointerup', document, 0);
      await fixture.whenStable();
      // Never narrower than 70.
      expect(host.columns()).toEqual({ table: { widths: { name: 100, Note: 70, apps: 100, route: 100 } } });
      expect(said()).toBe('Note is 70 pixels wide');
      expect(keys()).toEqual(['name', 'Note', 'apps', 'route']);
    });

    it('end when the release did not reach the page', async () => {
      layOut();
      pointer('pointerdown', grip('Note'), 200);
      pointer('pointermove', document, 260);
      pointer('pointermove', document, 300, 5, { buttons: 0 });
      pointer('pointermove', document, 320, 5, { buttons: 0 });
      await fixture.whenStable();
      expect(cols()).toEqual(['12rem', '', '5rem', '']);
      expect(host.columns()).toEqual({});
    });

    it('Escape and a press without a move leave them alone', async () => {
      layOut();
      pointer('pointerdown', grip('Note'), 200);
      pointer('pointermove', document, 260);
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      pointer('pointerup', document, 260);
      pointer('pointerdown', grip('Note'), 200);
      pointer('pointerup', document, 200);
      await fixture.whenStable();
      expect(host.columns()).toEqual({});
      expect(table().style.width).toBe('');
    });

    it('the panel changes them in steps', async () => {
      layOut();
      await open();
      await click(named('Make Note wider'));
      expect(host.columns().table!.widths).toEqual({ name: 100, Note: 120, apps: 100, route: 100 });
      th('Note').getBoundingClientRect = box(100, 0, 80, 30);
      await click(named('Make Note narrower'));
      expect(host.columns().table!.widths!['Note']).toBe(70);
    });

    it('a column shown later has the width the list gives it', async () => {
      host.config.update(c => ({ ...c, columns: [...c.columns, MENU] }));
      host.columns.set({ table: { widths: { name: 100, route: 90 } } });
      await fixture.whenStable();
      expect(cols()).toEqual(['', '100px', '10rem', '5rem', '90px']);
      expect(table().style.width).toBe('calc(4.5rem + 190px + 10rem + 5rem)');
    });

    it('a wrapped column can become narrower when it is fitted to its text', async () => {
      host.columns.set({ table: { widths: { name: 100, Note: 400, apps: 100, route: 100 }, wrap: ['Note'] } });
      await fixture.whenStable();
      layOut();
      expect(th('Note').style.minWidth).toBe('400px');
      th('Note').getBoundingClientRect = () => box(100, 0, table().style.width === 'max-content' ? Math.max(60, parseFloat(th('Note').style.minWidth) || 0) : 400, 30)();
      await open();
      await click(one('column-fit', panelRow('Note')));
      expect(host.columns().table!.widths!['Note']).toBe(70);
      expect(th('Note').style.minWidth).toBe('70px');
    });

    // Its content decides, and its heading only by its longest word.
    it('a wrapped heading does not keep its column wide when it is fitted', async () => {
      host.columns.set({ table: { wrap: ['Note'] } });
      await fixture.whenStable();
      layOut();
      const widthOf = (key: string) => th(key).querySelector<HTMLElement>('[data-heading]')!.style.width;
      const during: string[] = [];
      for (const key of ['Note', 'name']) {
        th(key).getBoundingClientRect = () => {
          if (table().style.width === 'max-content') during.push(widthOf(key));
          return box(0, 0, 100, 30)();
        };
      }
      await open();
      await click(one('column-fit', panelRow('Note')));
      expect([during, widthOf('Note')]).toEqual([['min-content'], '']);
      await click(one('column-fit', panelRow('name')));
      expect([during, widthOf('name')]).toEqual([['min-content', ''], '']);
    });

    it('a double-click fits a column to its text, whatever the totals say', async () => {
      layOut();
      host.totals.set({ label: 'Total', values: {} });
      await fixture.whenStable();
      const foot = root.querySelector('tfoot')!;
      th('Note').getBoundingClientRect = () => box(100, 0, table().style.width === 'max-content' && foot.style.display === 'none' ? 143.2 : 100, 30)();
      grip('Note').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await fixture.whenStable();
      expect(host.columns().table!.widths).toEqual({ name: 100, Note: 144, apps: 100, route: 100 });
      expect(foot.style.display).toBe('');
      expect(table().style.width).toBe('calc(444px)');
      expect(table().style.tableLayout).toBe('');
    });
  });
});
