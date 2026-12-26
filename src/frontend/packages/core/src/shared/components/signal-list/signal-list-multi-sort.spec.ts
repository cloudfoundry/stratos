import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, computed, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { SignalListComponent } from './signal-list.component';
import type { SignalListColumn, SignalListConfig, SignalListSort, SignalListViewMode } from './signal-list.component';
import { SignalListSortUi, sortSignalListRows } from './signal-list-sort';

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
  readonly sortUi = signal<SignalListSortUi>({});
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
    sortUi: this.sortUi,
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
  const chips = () => Array.from(root.querySelectorAll<HTMLElement>('[data-test="sort-chip"]'));
  const flipOf = (chip: HTMLElement) => one('sort-chip-flip', chip);
  const chipTexts = () => chips().map(c => flipOf(c).textContent!.replace(/\s+/g, ' ').trim());
  const pills = () => Array.from(root.querySelectorAll('[data-test="sort-pill"]')).map(p => p.textContent!.replace(/\s+/g, ' ').trim());
  const isTurned = (el: ParentNode) => el.querySelector('.material-icons')!.classList.contains('rotate-180');
  const named = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const choices = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[data-test="sort-pick-column"]'));
  const choice = (name: string) => choices().find(b => b.textContent!.trim() === name)!;
  const mode = () => ['single', 'multi'].filter(m => one(`sort-mode-${m}`).getAttribute('aria-pressed') === 'true').join();
  const isOff = (b: HTMLButtonElement) => !b.disabled && b.getAttribute('aria-disabled') === 'true';
  const ids = () => Array.from(root.querySelectorAll('[data-test="row"]')).map(r => r.querySelectorAll('td')[0].textContent!.trim());
  const click = async (el: HTMLElement, init: MouseEventInit = {}) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    await fixture.whenStable();
  };
  const headerClick = (header: string, init: MouseEventInit = {}) => click(th(header).querySelector('button')!, init);
  const open = () => click(one('sort-options-toggle'));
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

    it('a plain click in Single sorts by that column, then flips it, and keeps Match Case', async () => {
      await start({ field: 'severity', direction: 'desc', caseSensitive: true });
      host.pageIndex.set(2);
      await headerClick('App');
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc', caseSensitive: true });
      expect(host.pageIndex()).toBe(0);
      await headerClick('App');
      expect(host.sort()).toEqual({ field: 'app', direction: 'desc', caseSensitive: true });
      expect(mode()).toBe('single');
    });

    it('a plain click in Multi adds the column last, then flips it in place', async () => {
      await start({ ...SEVERITY_APP, caseSensitive: true });
      await headerClick('Package');
      expect(host.sort()).toEqual({ ...SEVERITY_APP_PKG, caseSensitive: true });
      await headerClick('App');
      expect(host.sort().then).toEqual([{ field: 'app', direction: 'desc' }, { field: 'pkg', direction: 'asc' }]);
    });

    it('Shift+click in Single turns Multi on, and Single comes back as it was', async () => {
      await start();
      expect(mode()).toBe('single');
      await headerClick('App', { shiftKey: true });
      expect(mode()).toBe('multi');
      await click(one('sort-mode-single'));
      expect(host.sort()).toEqual({ field: 'severity', direction: 'desc' });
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
    expect(chips().map(c => c.dataset['key'])).toEqual(['severity', 'app']);
    await headerClick('Severity', { shiftKey: true });
    expect(host.sort()).toEqual({ ...SEVERITY_APP, direction: 'asc' });
  });

  it('Match Case keeps the further levels', async () => {
    await start(SEVERITY_APP);
    await open();
    await click(one('sort-case-toggle'));
    expect(host.sort()).toEqual({ ...SEVERITY_APP, caseSensitive: true });
  });

  describe('Single and Multi', () => {
    it('starts in Multi when the sort has two levels, in Single otherwise', async () => {
      await start();
      expect(mode()).toBe('single');
      await start(SEVERITY_APP);
      expect(mode()).toBe('multi');
    });

    it('keeps the sort of the mode left, and Match Case', async () => {
      await start({ field: 'pkg', direction: 'desc', caseSensitive: true });
      host.pageIndex.set(2);
      // The first time, Multi starts from the single sort.
      await click(one('sort-mode-multi'));
      expect(mode()).toBe('multi');
      expect(host.sort()).toEqual({ field: 'pkg', direction: 'desc', caseSensitive: true });
      await headerClick('App');
      const multi = { field: 'pkg', direction: 'desc', caseSensitive: true, then: [{ field: 'app', direction: 'asc' }] };
      expect(host.sort()).toEqual(multi);

      host.pageIndex.set(2);
      await click(one('sort-mode-single'));
      expect(host.pageIndex()).toBe(0);
      expect(host.sort()).toEqual({ field: 'pkg', direction: 'desc', caseSensitive: true });
      await headerClick('Severity');
      await click(one('sort-mode-multi'));
      expect(host.sort()).toEqual(multi);
      await click(one('sort-mode-single'));
      expect(host.sort()).toEqual({ field: 'severity', direction: 'asc', caseSensitive: true });
    });

    it('Single starts from the first level when no single sort was kept', async () => {
      await start(SEVERITY_APP_PKG);
      await click(one('sort-mode-single'));
      expect(host.sort()).toEqual({ field: 'severity', direction: 'desc' });
      expect(one('sort-level-number')).toBeNull();
    });

    it('pressing the mode in use changes nothing', async () => {
      await start(SEVERITY_APP);
      host.pageIndex.set(2);
      await click(one('sort-mode-multi'));
      expect(host.sort()).toEqual(SEVERITY_APP);
      expect(host.pageIndex()).toBe(2);
    });

    it('leaves out a kept level whose column the list no longer has', async () => {
      host.sortUi.set({ mode: 'multi', single: { field: 'gone', direction: 'asc' } });
      await start(SEVERITY_APP);
      await click(one('sort-mode-single'));
      expect(host.sort()).toEqual({ field: 'severity', direction: 'desc' });
    });

    it('stays Multi when only one level is left', async () => {
      await start(SEVERITY_APP);
      await open();
      await click(named('Stop sorting by App'));
      expect(host.sort()).toEqual({ field: 'severity', direction: 'desc' });
      expect(mode()).toBe('multi');
      await headerClick('Package');
      expect(host.sort().then).toEqual([{ field: 'pkg', direction: 'asc' }]);
    });

    it('works without a place to keep the settings', async () => {
      host.config.update(c => ({ ...c, sortUi: undefined }));
      await start();
      await click(one('sort-mode-multi'));
      expect(mode()).toBe('multi');
      await open();
      expect(one('sort-options')).not.toBeNull();
    });
  });

  describe('sort options', () => {
    it('show and hide by a button that says which, in table and in card view', async () => {
      host.config.update(c => ({ ...c, viewMode: host.viewMode }));
      for (const view of ['table', 'card'] as const) {
        host.viewMode.set(view);
        await start(SEVERITY_APP);
        const toggle = one('sort-options-toggle');
        expect(toggle.textContent!.trim()).toBe('Show sort options');
        // The words say it: "Hide sort options, expanded" would say it twice.
        expect(toggle.hasAttribute('aria-expanded')).toBe(false);
        expect(one('sort-options')).toBeNull();
        expect(one('sort-controls')).toBeNull();
        expect(pills()).toEqual(['Severity sort, descending. Change direction', 'App sort, ascending. Change direction']);
        await open();
        expect(toggle.textContent!.trim()).toBe('Hide sort options');
        expect(host.sortUi().open).toBe(true);
        expect(pills()).toEqual([]);
        expect(one('sort-case-toggle')).not.toBeNull();
        // Focus order follows what is seen: the options come after the toolbar.
        const bar = root.querySelector('[data-keyboard-region="list-filters"]')!;
        expect(bar.compareDocumentPosition(one('sort-options')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(bar.contains(one('sort-options'))).toBe(false);
        await click(toggle);
        expect(one('sort-options')).toBeNull();
      }
    });

    it('has a chip per level that flips it, numbered from two on', async () => {
      await start();
      await open();
      expect(chipTexts()).toEqual(['Severity sort, descending. Change direction']);
      expect(one('sort-chip-number')).toBeNull();
      expect(named('Stop sorting by Severity')).toBeNull();

      await start(SEVERITY_APP);
      expect(chips().map(c => one('sort-chip-number', c).textContent!.trim())).toEqual(['1', '2']);
      const flip = flipOf(chips()[1]);
      flip.focus();
      await click(flip);
      expect(host.sort().then).toEqual([{ field: 'app', direction: 'desc' }]);
      expect(document.activeElement).toBe(flip);
    });

    it('hidden, leave a pill per level that flips it, in Single and in Multi', async () => {
      await start(SEVERITY_APP);
      const pill = root.querySelectorAll<HTMLElement>('[data-test="sort-pill"]')[1];
      pill.focus();
      await click(pill);
      expect(host.sort()).toEqual({ ...SEVERITY_APP, then: [{ field: 'app', direction: 'desc' }] });
      expect(document.activeElement).toBe(pill);

      await click(one('sort-mode-single'));
      await click(one('sort-pill'));
      expect(host.sort()).toMatchObject({ field: 'severity', direction: 'asc' });
      expect(mode()).toBe('single');
    });

    it('show the direction with the icon of the headers', async () => {
      await start(SEVERITY_APP);
      const pill = (i: number) => root.querySelectorAll('[data-test="sort-pill"]')[i];
      const expected = [isTurned(th('Severity')), isTurned(th('App'))];
      expect(expected).toEqual([false, true]);
      expect([isTurned(pill(0)), isTurned(pill(1))]).toEqual(expected);
      await open();
      expect(chips().map(isTurned)).toEqual(expected);
    });

    it('flip a level with a click on its number too', async () => {
      await start(SEVERITY_APP);
      await open();
      await click(one('sort-chip-number', chips()[0]));
      expect(host.sort()).toMatchObject({ field: 'severity', direction: 'asc' });
    });

    it('moves a level and keeps focus on its button', async () => {
      await start(SEVERITY_APP_PKG);
      await open();
      expect(isOff(named('Sort by Severity earlier'))).toBe(true);
      expect(isOff(named('Sort by Package later'))).toBe(true);
      for (const expected of [['severity', 'pkg', 'app'], ['pkg', 'severity', 'app'], ['pkg', 'severity', 'app']]) {
        named('Sort by Package earlier').focus();
        await click(named('Sort by Package earlier'));
        expect(chips().map(c => c.dataset['key'])).toEqual(expected);
        expect(document.activeElement).toBe(named('Sort by Package earlier'));
      }
      expect(host.sort()).toEqual({
        field: 'pkg', direction: 'asc', then: [{ field: 'severity', direction: 'desc' }, { field: 'app', direction: 'asc' }],
      });
      await click(named('Sort by Package later'));
      expect(host.sort().field).toBe('severity');
    });

    it('removes a level and focuses the next chip', async () => {
      await start(SEVERITY_APP_PKG);
      await open();
      await click(named('Stop sorting by App'));
      expect(host.sort()).toEqual({ ...SEVERITY_APP, then: [{ field: 'pkg', direction: 'asc' }] });
      expect(document.activeElement).toBe(flipOf(chips()[1]));
      await click(named('Stop sorting by Package'));
      expect(document.activeElement).toBe(flipOf(chips()[0]));
    });

    it('Reset goes back to the default sort and its mode, and forgets the kept sorts', async () => {
      await start({ ...SEVERITY_APP_PKG, caseSensitive: true });
      await open();
      await click(one('sort-mode-single'));
      host.pageIndex.set(2);
      await click(one('sort-reset'));
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });
      expect(host.pageIndex()).toBe(0);
      expect(host.sortUi()).toEqual({ open: true });
      expect(mode()).toBe('single');
      await click(one('sort-mode-multi'));
      expect(host.sort()).toEqual({ field: 'app', direction: 'asc' });

      host.config.update(c => ({ ...c, defaultSort: SEVERITY_APP }));
      await click(one('sort-mode-single'));
      await click(one('sort-reset'));
      expect([host.sort(), mode()]).toEqual([SEVERITY_APP, 'multi']);

      host.config.update(c => ({ ...c, defaultSort: undefined }));
      await fixture.whenStable();
      expect(one('sort-reset')).toBeNull();
    });

    it('drags a chip to another place, and not when it is the only one', async () => {
      await start(SEVERITY_APP_PKG);
      await open();
      const boxes = () => chips().forEach((c, i) => {
        c.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 90, top: 0, bottom: 30, width: 90, height: 30 }) as DOMRect;
      });
      boxes();
      const pointer = (type: string, target: EventTarget, x: number, init: PointerEventInit = {}) =>
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 10, buttons: 1, ...init }));
      pointer('pointerdown', chips()[2], 250);
      pointer('pointermove', document, 10);
      pointer('pointerup', document, 10);
      await fixture.whenStable();
      expect(chips().map(c => c.dataset['key'])).toEqual(['pkg', 'severity', 'app']);

      // A swipe on a touch screen scrolls.
      boxes();
      pointer('pointerdown', chips()[2], 250, { pointerType: 'touch' });
      pointer('pointermove', document, 10);
      pointer('pointerup', document, 10);
      await fixture.whenStable();
      expect(chips().map(c => c.dataset['key'])).toEqual(['pkg', 'severity', 'app']);
    });
  });

  describe('choosing a column', () => {
    const pick = () => click(one('sort-pick'));

    it('in Single sorts by it, in Multi adds it, until none is left', async () => {
      await start();
      await open();
      expect(one('sort-pick').textContent!.trim()).toBe('Sort by…');
      await pick();
      expect(choices().map(b => b.textContent!.trim())).toEqual(['App', 'Package']);
      await click(choice('Package'));
      expect(host.sort()).toEqual({ field: 'pkg', direction: 'asc' });
      expect(choices()).toHaveLength(0);
      expect(document.activeElement).toBe(one('sort-pick'));

      await click(one('sort-mode-multi'));
      expect(one('sort-pick').textContent!.trim()).toBe('+ Add column');
      for (const name of ['Severity', 'App']) {
        await pick();
        await click(choice(name));
      }
      expect(host.sort()).toEqual({
        field: 'pkg', direction: 'asc', then: [{ field: 'severity', direction: 'asc' }, { field: 'app', direction: 'asc' }],
      });
      expect(isOff(one('sort-pick'))).toBe(true);
      await pick();
      expect(choices()).toHaveLength(0);
      expect(one('sort-pick').getAttribute('aria-expanded')).toBe('false');
    });

    const menu = () => one('sort-pick-menu');

    it('Escape closes it, goes no further, and focuses its button', async () => {
      await start();
      await open();
      await pick();
      expect(menu().id).toBe(one('sort-pick').getAttribute('aria-controls'));
      choices()[0].focus();
      let reachedDocument = false;
      const listener = () => { reachedDocument = true; };
      document.addEventListener('keydown', listener);
      const press = () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      press();
      await fixture.whenStable();
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(one('sort-pick'));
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
      await open();
      const before = root.querySelector<HTMLButtonElement>('#elsewhere')!;
      for (const next of [one('sort-case-toggle'), flipOf(chips()[0]), th('App').querySelector('button')!, before]) {
        await pick();
        choices()[0].focus();
        one('sort-pick').focus();
        await fixture.whenStable();
        expect(menu()).not.toBeNull();

        next.focus();
        await fixture.whenStable();
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(next);

        // Closed, it no longer answers Escape.
        next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.activeElement).toBe(next);
      }
    });

    it('stays open when a press on its own space puts focus on the page', async () => {
      await start();
      await open();
      await pick();
      root.querySelector('main')!.focus();
      await click(menu());
      expect(menu()).not.toBeNull();
    });

    it('a click on nothing in particular closes it and focuses its button, without scrolling', async () => {
      await start();
      await open();
      for (const focused of [() => choices()[0], () => root.querySelector('main')!]) {
        await pick();
        const focus = vi.spyOn(one('sort-pick'), 'focus');
        focused().focus();
        await click(root.querySelector('p')!);
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(one('sort-pick'));
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
        focus.mockRestore();
      }
    });

    it('a click on a control closes it and leaves focus there', async () => {
      await start();
      await open();
      const elsewhere = root.querySelector<HTMLButtonElement>('#elsewhere')!;
      await pick();
      elsewhere.focus();
      await click(elsewhere);
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(elsewhere);

      // Safari does not focus a pressed button. This one also stops its
      // click, as the row menus do.
      await pick();
      const main = root.querySelector('main')!;
      main.focus();
      await click(elsewhere);
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(main);
    });
  });

  // Its rows are sorted elsewhere, by one level: offering more would show an
  // order that is not applied.
  describe('how a column sorts', () => {
    const kind = (chip = chips()[0]) => one('sort-kind', chip);
    const radios = () => Array.from(root.querySelectorAll<HTMLInputElement>('[data-test="sort-kind-choice"]'));
    const caseOf = (chip = chips()[0]) => one('sort-chip-case', chip);
    const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();
    const HOWS: SignalListColumn<Finding>[] = COLUMNS.map(c =>
      c.key === 'app' ? { ...c, sorts: ['natural', 'alphanumeric'] } : c.key === 'pkg' ? { ...c, sorts: ['semver', 'natural'] } : c);

    beforeEach(async () => {
      host.config.update(c => ({ ...c, columns: HOWS }));
      host.sort.set({ field: 'app', direction: 'asc', then: [{ field: 'severity', direction: 'desc' }, { field: 'pkg', direction: 'asc' }] });
      await fixture.whenStable();
      await open();
    });

    it('is offered where the column has more than one sort, and takes the place of the Match Case of the list', () => {
      expect(chips().map(c => [kind(c) && text(kind(c)), !!caseOf(c)])).toEqual([
        ['App sorts: Naturalarrow_drop_down', true], [null, false], ['Package sorts: Semverarrow_drop_down', false],
      ]);
      expect(one('sort-case-toggle')).toBeNull();
    });

    it('opens the sorts with an example each, keeps the choice and goes to the first page', async () => {
      host.pageIndex.set(2);
      await click(kind());
      expect(radios().map(r => [text(r.closest('label')!), r.checked])).toEqual([
        ['Naturalapp-2, app-10', true], ['Alphanumericapp-10, app-2', false],
      ]);
      radios()[1].click();
      await fixture.whenStable();
      expect(host.sortUi().how).toEqual({ app: { kind: 'alphanumeric' } });
      expect(host.pageIndex()).toBe(0);
      expect(text(kind())).toContain('Alphanumeric');

      root.querySelector('[data-test="sort-kind-menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await fixture.whenStable();
      expect(radios()).toEqual([]);
      expect(document.activeElement).toBe(kind());
    });

    it('has its own Match Case beside the kept sort', async () => {
      host.sortUi.update(ui => ({ ...ui, how: { app: { kind: 'alphanumeric' } } }));
      await click(caseOf());
      expect(host.sortUi().how).toEqual({ app: { kind: 'alphanumeric', caseSensitive: true } });
      expect(caseOf().getAttribute('aria-pressed')).toBe('true');
      await click(caseOf());
      expect(host.sortUi().how!['app'].caseSensitive).toBe(false);
    });

    it('stays when its column leaves the sort, and Reset sort forgets it', async () => {
      await click(caseOf());
      await click(named('Stop sorting by App'));
      expect(host.sortUi().how).toEqual({ app: { caseSensitive: true } });
      await click(one('sort-reset'));
      expect(host.sortUi().how).toBeUndefined();
    });

    it('a press in the open sorts does not drag the chip', async () => {
      await click(kind());
      const seen = vi.fn();
      chips()[0].addEventListener('pointerdown', seen);
      radios()[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(seen).not.toHaveBeenCalled();
    });
  });

  it('a list without multiSort has one level and the controls it had', async () => {
    host.config.update(c => ({ ...c, multiSort: undefined, viewMode: host.viewMode }));
    await start();
    expect(one('sort-options-toggle')).toBeNull();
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
    expect(one('sort-options-toggle')).toBeNull();
  });
});
