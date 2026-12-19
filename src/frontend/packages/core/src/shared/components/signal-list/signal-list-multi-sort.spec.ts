import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, computed, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { SignalListComponent } from './signal-list.component';
import type { SignalListColumn, SignalListConfig, SignalListSort, SignalListViewMode } from './signal-list.component';
import { sortSignalListRows } from './signal-list-sort';

interface Finding { id: string; app: string; severity: string; pkg: string }

const RANK = ['LOW', 'HIGH', 'CRITICAL'];
const COLUMNS: SignalListColumn<Finding>[] = [
  { key: 'id', header: 'Finding', render: r => r.id },
  { key: 'severity', header: 'Severity', sortField: r => RANK.indexOf(r.severity), render: r => r.severity },
  { key: 'app', header: 'App', sortField: 'app', render: r => r.app },
  { key: 'pkg', header: 'Package', sortField: 'pkg', render: r => r.pkg },
];
const ROWS: Finding[] = [
  { id: '1', app: 'web', severity: 'LOW', pkg: 'zlib' },
  { id: '2', app: 'web', severity: 'HIGH', pkg: 'curl' },
  { id: '3', app: 'api', severity: 'HIGH', pkg: 'openssl' },
  { id: '4', app: 'api', severity: 'HIGH', pkg: 'bash' },
];

@Component({
  standalone: true,
  imports: [SignalListComponent],
  // As on a page: the list is inside <main>, which takes focus from a press
  // on anything in it that cannot.
  template: `<main tabindex="-1">
    <button id="elsewhere" (click)="$event.stopPropagation()">Elsewhere</button>
    <p>Text</p>
    <app-signal-list [config]="config()" />
  </main>`,
})
class MultiSortHost {
  readonly sort = signal<SignalListSort>({ field: 'severity', direction: 'desc' });
  readonly pageIndex = signal(0);
  readonly viewMode = signal<SignalListViewMode>('table');
  readonly config = signal<SignalListConfig<Finding>>({
    pagedItems: computed(() => sortSignalListRows(ROWS, COLUMNS, this.sort())),
    totalFilteredResults: signal(ROWS.length),
    totalPages: signal(3),
    pageIndex: this.pageIndex,
    pageSize: signal(10),
    isAnyLoading: signal(false),
    errorsByCnsi: signal(new Map<string, unknown>()),
    columns: COLUMNS,
    getRowKey: r => r.id,
    sort: this.sort,
    defaultSort: { field: 'app', direction: 'asc' },
    multiSort: true,
  });
}

const SEVERITY_APP: SignalListSort = { field: 'severity', direction: 'desc', then: [{ field: 'app', direction: 'asc' }] };
const SEVERITY_APP_PKG: SignalListSort = { ...SEVERITY_APP, then: [...SEVERITY_APP.then!, { field: 'pkg', direction: 'asc' }] };

describe('SignalListComponent sort levels', () => {
  let fixture: ComponentFixture<MultiSortHost>;
  let host: MultiSortHost;
  let root: HTMLElement;

  const one = <E extends HTMLElement = HTMLButtonElement>(test: string, within: ParentNode = root) =>
    within.querySelector<E>(`[data-test="${test}"]`)!;
  const th = (header: string) =>
    Array.from(root.querySelectorAll<HTMLElement>('thead th')).find(h => h.textContent!.includes(header))!;
  const levelNumber = (header: string) => one('sort-level-number', th(header))?.textContent?.trim() ?? null;
  const levels = () => Array.from(root.querySelectorAll<HTMLElement>('[data-test="sort-level"]'));
  const named = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const isOff = (b: HTMLButtonElement) => !b.disabled && b.getAttribute('aria-disabled') === 'true';
  const ids = () => Array.from(root.querySelectorAll('[data-test="row"]')).map(r => r.querySelectorAll('td')[0].textContent!.trim());
  const click = async (el: HTMLElement, init: MouseEventInit = {}) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    await fixture.whenStable();
  };
  const headerClick = (header: string, init: MouseEventInit = {}) => click(th(header).querySelector('button')!, init);
  const open = () => click(one('sort-panel-toggle'));
  const start = async (sort?: SignalListSort) => {
    if (sort) host.sort.set(sort);
    await fixture.whenStable();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    fixture = TestBed.createComponent(MultiSortHost);
    host = fixture.componentInstance;
    root = fixture.nativeElement;
    // Focus only moves between elements that are in the document.
    document.body.appendChild(root);
  });
  afterEach(() => root.remove());

  describe('headers', () => {
    it('Shift+click adds a column ascending, then flips it in place', async () => {
      await start();
      host.pageIndex.set(2);
      await headerClick('App', { shiftKey: true });
      expect(host.sort()).toEqual(SEVERITY_APP);
      expect(host.pageIndex()).toBe(0);
      expect(ids()).toEqual(['3', '4', '2', '1']);

      await headerClick('Package', { shiftKey: true });
      expect(host.sort()).toEqual(SEVERITY_APP_PKG);
      expect(ids()).toEqual(['4', '3', '2', '1']);

      await headerClick('App', { shiftKey: true });
      expect(host.sort().then).toEqual([{ field: 'app', direction: 'desc' }, { field: 'pkg', direction: 'asc' }]);
      await headerClick('Severity', { shiftKey: true });
      expect(host.sort()).toMatchObject({ field: 'severity', direction: 'asc' });
      expect(host.sort().then).toHaveLength(2);
    });

    it('Shift+Enter does the same, once', async () => {
      await start();
      const press = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
      th('App').querySelector('button')!.dispatchEvent(press);
      await fixture.whenStable();
      expect(host.sort()).toEqual(SEVERITY_APP);
      // The button's own click must not follow, or the level would flip.
      expect(press.defaultPrevented).toBe(true);
    });

    it('a plain click goes back to one level and keeps Match Case', async () => {
      await start({ ...SEVERITY_APP_PKG, caseSensitive: true });
      await headerClick('App');
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc', caseSensitive: true });
      await headerClick('App');
      expect(host.sort()).toEqual({ field: 'app', direction: 'desc', caseSensitive: true });
    });

    it('numbers the levels when there are two or more', async () => {
      await start();
      expect(levelNumber('Severity')).toBeNull();
      await headerClick('App', { shiftKey: true });
      expect([levelNumber('Severity'), levelNumber('App'), levelNumber('Package')]).toEqual(['1', '2', null]);
    });

    it('puts aria-sort on the first level only', async () => {
      await start(SEVERITY_APP);
      const ariaSort = () => Array.from(root.querySelectorAll('thead th')).map(h => h.getAttribute('aria-sort'));
      expect(ariaSort()).toEqual([null, 'descending', null, null]);
      await start({ field: 'app', direction: 'asc', then: [{ field: 'severity', direction: 'desc' }] });
      expect(ariaSort()).toEqual([null, null, 'ascending', null]);
    });
  });

  it('says the order in a polite live region', async () => {
    await start();
    const text = one<HTMLElement>('sort-order');
    expect(text.getAttribute('role')).toBe('status');
    expect(text.textContent!.trim()).toBe('Sorted by Severity, descending');
    await headerClick('App', { shiftKey: true });
    // The same element: a region added with its text is not announced.
    expect(one<HTMLElement>('sort-order')).toBe(text);
    expect(text.textContent!.trim()).toBe('Sorted by Severity, descending, then App, ascending');
  });

  it('ignores a stored level whose column the list no longer has', async () => {
    await start({ field: 'gone', direction: 'asc', then: [{ field: 'app', direction: 'asc' }] });
    expect(one<HTMLElement>('sort-order').textContent!.trim()).toBe('Sorted by App, ascending');
    expect(th('App').getAttribute('aria-sort')).toBe('ascending');
    expect(levelNumber('App')).toBeNull();
  });

  it('a plain click flips the first level shown, whatever the stored sort begins with', async () => {
    await start({ field: 'gone', direction: 'asc', then: [{ field: 'app', direction: 'asc' }] });
    await headerClick('App');
    expect(host.sort()).toEqual({ field: 'app', direction: 'desc' });
  });

  it('uses a column once when the stored sort repeats it', async () => {
    await start({ ...SEVERITY_APP, then: [{ field: 'severity', direction: 'asc' }, ...SEVERITY_APP.then!] });
    expect(one<HTMLElement>('sort-order').textContent!.trim()).toBe('Sorted by Severity, descending, then App, ascending');
    await open();
    expect(levels().map(l => l.querySelector('select')!.value)).toEqual(['severity', 'app']);
    await headerClick('Severity', { shiftKey: true });
    expect(host.sort()).toEqual({ ...SEVERITY_APP, direction: 'asc' });
  });

  it('Match Case keeps the further levels', async () => {
    await start(SEVERITY_APP);
    await click(one('sort-case-toggle'));
    expect(host.sort()).toEqual({ ...SEVERITY_APP, caseSensitive: true });
  });

  describe('panel', () => {
    it('opens from the Sort button, in table and in card view', async () => {
      host.config.update(c => ({ ...c, viewMode: host.viewMode }));
      for (const mode of ['table', 'card'] as const) {
        host.viewMode.set(mode);
        await start();
        const toggle = one('sort-panel-toggle');
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(one('sort-panel')).toBeNull();
        expect(one('sort-controls')).toBeNull();
        expect(one('sort-case-toggle')).not.toBeNull();
        await open();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(one('sort-panel').id).toBe(toggle.getAttribute('aria-controls'));
        await click(toggle);
        expect(one('sort-panel')).toBeNull();
      }
    });

    it('shows a row per level, each column offered once', async () => {
      await start(SEVERITY_APP);
      await open();
      const selects = levels().map(l => l.querySelector('select')!);
      expect(levels().map(l => l.querySelector('label')!.textContent!.trim())).toEqual(['Sort by', 'Then by']);
      expect(levels().map(l => l.querySelector('label')!.htmlFor)).toEqual(selects.map(s => s.id));
      expect(selects.map(s => s.value)).toEqual(['severity', 'app']);
      expect(selects.map(s => Array.from(s.options).map(o => o.text))).toEqual([['Severity', 'Package'], ['App', 'Package']]);
      expect(levels().map(l => one('sort-level-direction', l).lastElementChild!.textContent)).toEqual(['Descending', 'Ascending']);
    });

    it('changes the column and the direction of a level', async () => {
      await start(SEVERITY_APP);
      await open();
      const select = levels()[1].querySelector('select')!;
      select.value = 'pkg';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await fixture.whenStable();
      expect(host.sort()).toEqual({ ...SEVERITY_APP, then: [{ field: 'pkg', direction: 'asc' }] });
      // The same select stays, and focus with it.
      expect(levels()[1].querySelector('select')).toBe(select);

      await click(one('sort-level-direction', levels()[1]));
      expect(host.sort().then).toEqual([{ field: 'pkg', direction: 'desc' }]);
    });

    it('adds the first unused column until none is left', async () => {
      await start({ field: 'app', direction: 'asc' });
      await open();
      const add = one('sort-add-level');
      expect(add.hasAttribute('aria-disabled')).toBe(false);
      await click(add);
      expect(host.sort().then).toEqual([{ field: 'severity', direction: 'asc' }]);
      await click(add);
      expect(host.sort().then).toEqual([{ field: 'severity', direction: 'asc' }, { field: 'pkg', direction: 'asc' }]);
      expect(isOff(add)).toBe(true);
      await click(add);
      expect(host.sort().then).toHaveLength(2);
    });

    it('moves a level and keeps focus on its button, or its select at the end', async () => {
      await start(SEVERITY_APP_PKG);
      await open();
      expect(isOff(named('Move Severity up'))).toBe(true);
      expect(isOff(named('Move Package down'))).toBe(true);

      named('Move Package up').focus();
      await click(named('Move Package up'));
      expect(host.sort().then!.map(l => l.field)).toEqual(['pkg', 'app']);
      expect(document.activeElement).toBe(named('Move Package up'));

      await click(named('Move Package up'));
      expect(host.sort()).toEqual({
        field: 'pkg', direction: 'asc', then: [{ field: 'severity', direction: 'desc' }, { field: 'app', direction: 'asc' }],
      });
      expect(levels().map(l => l.querySelector('select')!.value)).toEqual(['pkg', 'severity', 'app']);
      expect(document.activeElement).toBe(levels()[0].querySelector('select'));

      await click(named('Move Package up'));
      expect(host.sort().field).toBe('pkg');

      await click(named('Move Package down'));
      expect(host.sort().field).toBe('severity');
      expect(document.activeElement).toBe(named('Move Package down'));
      await click(named('Move Package down'));
      expect(document.activeElement).toBe(levels()[2].querySelector('select'));
    });

    it('removes a level, but not the only one, and keeps focus in the panel', async () => {
      await start(SEVERITY_APP);
      await open();
      named('Remove Severity').focus();
      await click(named('Remove Severity'));
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });
      expect(document.activeElement).toBe(levels()[0].querySelector('select'));
      expect(isOff(named('Remove App'))).toBe(true);
      await click(named('Remove App'));
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });
    });

    it('Reset goes back to the default sort of the list', async () => {
      host.pageIndex.set(2);
      await start({ ...SEVERITY_APP_PKG, caseSensitive: true });
      await open();
      await click(one('sort-reset'));
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });
      expect(host.pageIndex()).toBe(0);
      expect(levels()).toHaveLength(1);
    });

    it('Escape closes it, goes no further, and focuses its button', async () => {
      await start();
      await open();
      levels()[0].querySelector('select')!.focus();
      let reachedDocument = false;
      const listener = () => { reachedDocument = true; };
      document.addEventListener('keydown', listener);
      const press = () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      press();
      await fixture.whenStable();
      expect(one('sort-panel')).toBeNull();
      expect(document.activeElement).toBe(one('sort-panel-toggle'));
      // A dialog around the list closes on the Escape that reaches it.
      expect(reachedDocument).toBe(false);
      press();
      document.removeEventListener('keydown', listener);
      expect(reachedDocument).toBe(true);
    });

    // Open, it covers the headers and first rows, so it must not stay over
    // the control that has focus (WCAG 2.4.11).
    it('closes when focus leaves it and its button, and leaves focus alone', async () => {
      await start();
      const before = root.querySelector<HTMLButtonElement>('#elsewhere')!;
      for (const next of [one('sort-case-toggle'), th('App').querySelector('button')!, before]) {
        await open();
        levels()[0].querySelector('select')!.focus();
        one('sort-panel-toggle').focus();
        await fixture.whenStable();
        expect(one('sort-panel')).not.toBeNull();

        next.focus();
        await fixture.whenStable();
        expect(one('sort-panel')).toBeNull();
        expect(document.activeElement).toBe(next);

        // Closed, it no longer answers Escape.
        next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.activeElement).toBe(next);
      }
    });

    it('stays open while its own controls come and go', async () => {
      await start(SEVERITY_APP_PKG);
      await open();
      const press = async (button: HTMLButtonElement) => {
        button.focus();
        await click(button);
        expect(one('sort-panel')).not.toBeNull();
        expect(one('sort-panel').contains(document.activeElement)).toBe(true);
      };
      await press(named('Move App up'));
      await press(named('Remove Package'));
      await press(named('Remove App'));
      await press(one('sort-add-level'));
      await press(one('sort-reset'));
    });

    it('stays open when a press on its own space puts focus on the page', async () => {
      await start();
      await open();
      root.querySelector('main')!.focus();
      await click(one('sort-panel'));
      expect(one('sort-panel')).not.toBeNull();
    });

    it('a click on nothing in particular closes it and focuses its button, without scrolling', async () => {
      await start();
      for (const focused of [() => levels()[0].querySelector('select')!, () => root.querySelector('main')!]) {
        await open();
        const focus = vi.spyOn(one('sort-panel-toggle'), 'focus');
        focused().focus();
        await click(root.querySelector('p')!);
        expect(one('sort-panel')).toBeNull();
        expect(document.activeElement).toBe(one('sort-panel-toggle'));
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
        focus.mockRestore();
      }
    });

    it('a click on a control closes it and leaves focus there', async () => {
      await start();
      const elsewhere = root.querySelector<HTMLButtonElement>('#elsewhere')!;
      await open();
      elsewhere.focus();
      await click(elsewhere);
      expect(one('sort-panel')).toBeNull();
      expect(document.activeElement).toBe(elsewhere);

      // Safari does not focus a pressed button. This one also stops its
      // click, as the row menus do.
      await open();
      const main = root.querySelector('main')!;
      main.focus();
      await click(elsewhere);
      expect(one('sort-panel')).toBeNull();
      expect(document.activeElement).toBe(main);
    });
  });

  // Its rows are sorted elsewhere, by one level: offering more would show an
  // order that is not applied.
  it('a list without multiSort has one level and the controls it had', async () => {
    host.config.update(c => ({ ...c, multiSort: undefined, viewMode: host.viewMode }));
    await start();
    expect(one('sort-panel-toggle')).toBeNull();
    expect(one('sort-order')).toBeNull();

    await headerClick('App', { shiftKey: true });
    expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });
    const press = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    th('Severity').querySelector('button')!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false);
    expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });

    await start(SEVERITY_APP);
    expect(one('sort-level-number')).toBeNull();

    host.viewMode.set('card');
    await fixture.whenStable();
    expect(one('sort-controls').querySelector('select')).not.toBeNull();
    expect(one('sort-case-toggle')).not.toBeNull();
    expect(one('sort-panel-toggle')).toBeNull();
  });
});
