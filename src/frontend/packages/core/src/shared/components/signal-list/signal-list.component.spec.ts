import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Component, computed, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { EndpointModel } from '@stratosui/store';
import { seedEndpointsDataService } from '@stratosui/store/testing';
import { SignalListComponent } from './signal-list.component';
import type { SignalListColumn, SignalListConfig, SignalListDropdown, SignalListDropdownOption, SignalListMultiFilter, SignalListRowState } from './signal-list.component';
import type { SignalListRangeValue } from './range-filter';
import { SignalListCellTemplateDirective } from './signal-list-cell-template.directive';

// SignalListComponent now applies [routerLink] to the card / table row when a
// link column is present, so the RouterLink directive needs a router injector.
// The error banner names endpoints from EndpointsDataService, which needs an
// HttpClient (the testing backend: no request leaves the test).
beforeEach(() => {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
});

// A button that can be off is never `disabled`: Chromium takes focus off a
// focused button that becomes disabled and puts it on the page body (WCAG
// 2.4.3), and pressing Refresh, Clear or Next page turns that button off.
// It is aria-disabled instead, and its handler ignores the press.
const isOff = (b: HTMLButtonElement) => !b.disabled && b.getAttribute('aria-disabled') === 'true';
const isOn = (b: HTMLButtonElement) => !b.disabled && !b.hasAttribute('aria-disabled');

@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config" />`
})
class Host {
  items = signal([{ name: 'one' }, { name: 'two' }]);
  pageIndex = signal(0);
  pageSize = signal(10);
  // Signal-backed so a test that swaps the config after the first
  // render schedules change detection (zoneless, like the app).
  readonly configState = signal<SignalListConfig<{ name: string }>>({
    pagedItems: this.items.asReadonly(),
    totalFilteredResults: signal(2).asReadonly(),
    totalPages: signal(1).asReadonly(),
    pageIndex: this.pageIndex,
    pageSize: this.pageSize,
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
    columns: [{ header: 'Name', render: r => r.name }],
    getRowKey: r => r.name,
    // Inline refresh indicator lives on this button; onRefresh must be
    // present for the button (and therefore the refreshing-state spinner)
    // to render.
    onRefresh: () => {},
  });
  get config(): SignalListConfig<{ name: string }> { return this.configState(); }
  set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
}

describe('SignalListComponent', () => {
  it('renders a row per paged item', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const rows = fixture.nativeElement.querySelectorAll('[data-test="row"]');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('one');
    expect(rows[1].textContent).toContain('two');
  });

  // Cards are 16rem minimum by default; a list of wide cards (the autoscaler
  // metric charts) sets its own minimum so one card is not squeezed.
  it('lays out cards with the configured minimum width', async () => {
    const columns = async (cardMinWidth?: string) => {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode: signal<'table' | 'card'>('card'),
        cardMinWidth,
      };
      await fixture.whenStable();
      return (fixture.nativeElement.querySelector('[data-test="card-grid"]') as HTMLElement).style.gridTemplateColumns;
    };
    expect(await columns()).toBe('repeat(auto-fill, minmax(min(16rem, 100%), 1fr))');
    expect(await columns('40rem')).toBe('repeat(auto-fill, minmax(min(40rem, 100%), 1fr))');
  });

  // The star / kebab column had an empty header cell (WCAG 1.3.1); it is
  // named for assistive technology only, since the cells need no visible label.
  it('names the control column header for screen readers', async () => {
    const headerText = async (columns: SignalListConfig<{ name: string }>['columns']) => {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.config = { ...fixture.componentInstance.config, columns };
      await fixture.whenStable();
      const th = fixture.nativeElement.querySelector('thead th') as HTMLElement;
      expect(th.querySelector('.sr-only')).not.toBeNull();
      return th.textContent?.trim();
    };
    const name = { header: 'Name', render: (r: { name: string }) => r.name };
    const favorite = { header: '', kind: 'favorite' as const, render: () => '', favorite: { keys: signal(new Set<string>()), toggle: () => {} } };
    const actions = { header: '', kind: 'actions' as const, render: () => '', actions: () => [{ label: 'Delete', invoke: () => {} }] };
    expect(await headerText([name, favorite])).toBe('Favorite');
    expect(await headerText([name, actions])).toBe('Actions');
    expect(await headerText([name, favorite, actions])).toBe('Favorite and actions');
  });

  // A radio or checkbox column with no header text had an empty header cell;
  // it is named for assistive technology only, like the control column.
  it('names an empty choice column header for screen readers', async () => {
    const headerText = async (column: SignalListConfig<{ name: string }>['columns'][number]) => {
      const fixture = TestBed.createComponent(Host);
      const name = { header: 'Name', render: (r: { name: string }) => r.name };
      fixture.componentInstance.config = { ...fixture.componentInstance.config, columns: [column, name] };
      await fixture.whenStable();
      const th = fixture.nativeElement.querySelector('thead th') as HTMLElement;
      return { sr: th.querySelector('.sr-only')?.textContent?.trim() ?? null, text: th.textContent?.trim() };
    };
    const radio = { header: '', key: 'radio', kind: 'radio' as const, render: () => '', radio: { selectedKey: signal<string | null>(null) } };
    const checkbox = { header: '', key: 'select', kind: 'checkbox' as const, render: () => '', checkbox: { selectedKeys: signal(new Set<string>()) } };
    expect(await headerText(radio)).toEqual({ sr: 'Select', text: 'Select' });
    expect(await headerText(checkbox)).toEqual({ sr: 'Select', text: 'Select' });
    // A header with text keeps it.
    expect((await headerText({ ...radio, header: 'Pick' })).sr).toBeNull();
  });

  it('row-action menu items expose data-test hooks (label default, dataTest override)', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { header: 'Name', render: r => r.name },
        {
          header: '', kind: 'actions', render: () => '',
          actions: () => [
            { label: 'Delete', invoke: () => {} },
            { label: 'Rename', dataTest: 'rename-row', invoke: () => {} },
          ],
        },
      ],
    };
    await fixture.whenStable();
    fixture.nativeElement.querySelector('[data-test="row-actions"]').click();
    await fixture.whenStable();
    const menu = fixture.nativeElement.querySelector('[data-test="row-actions-menu"]');
    expect(menu.querySelector('[data-test="row-action-Delete"]')).not.toBeNull();
    expect(menu.querySelector('[data-test="rename-row"]')).not.toBeNull();
  });

  // Typing in the name filter or picking a filter changed the list with
  // nothing said (WCAG 4.1.3). A status line, empty until the person
  // changes a filter, then says how many results the list holds.
  it('says the result count once the person changes a filter', async () => {
    const fixture = TestBed.createComponent(Host);
    const nameFilter = signal('');
    const total = signal(2);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      nameFilter,
      totalFilteredResults: total.asReadonly(),
    };
    await fixture.whenStable();
    const status = () => (fixture.nativeElement as HTMLElement).querySelector('[data-test="result-status"]');
    expect(status()?.getAttribute('role')).toBe('status');
    expect(status()!.textContent!.trim()).toBe('');

    nameFilter.set('node');
    total.set(1);
    await fixture.whenStable();
    expect(status()!.textContent!.trim()).toBe('1 result');

    nameFilter.set('');
    total.set(2);
    await fixture.whenStable();
    expect(status()!.textContent!.trim()).toBe('2 results');
  });

  // A field's edge shows where to type: it takes the field border token,
  // drawn at 3:1 or more (WCAG 1.4.11), not the faint card border.
  it('draws the toolbar fields with the field border', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const fields = [...fixture.nativeElement.querySelectorAll('input[type=text], select')] as HTMLElement[];
    expect(fields.length).toBeGreaterThan(0);
    for (const f of fields) {
      expect(f.className, f.outerHTML.slice(0, 80)).toContain('border-input-border');
      expect(f.className).not.toContain('border-content-border');
    }
  });

  // In a low or narrow window the page scrolls and the list is as high as its
  // rows (WCAG 1.4.10). On a page that makes the list a flex box, what is in
  // it must not shrink, or no row is left to see.
  it('does not shrink to its toolbar in a low window', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const list = (fixture.nativeElement as HTMLElement).querySelector('app-signal-list')!.firstElementChild!;
    expect(['tight:h-auto', 'tight:shrink-0'].filter(c => !list.classList.contains(c))).toEqual([]);
  });

  // The heading row stays on top while the table scrolls. A control that gets
  // the focus with Shift+Tab must stop below it (WCAG 2.4.11), and wrapped
  // headings make it taller. The test DOM has no layout, so the heights are
  // made up and this checks the style. Not on the scroll area itself: that
  // moves the rows when a heading gets the focus.
  describe('heading row', () => {
    let observers: { run: () => void; targets: Set<Element> }[];
    const setUp = async (heading: number, area: number) => {
      const fixture = TestBed.createComponent(Host);
      const root = fixture.nativeElement as HTMLElement;
      const size = { heading, area, rows: 2000 };
      vi.spyOn(HTMLTableSectionElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 400, size.heading));
      await fixture.whenStable();
      const body = root.querySelector('[data-test="scroll-body"]')!;
      Object.defineProperty(body, 'clientHeight', { configurable: true, get: () => size.area });
      Object.defineProperty(body, 'scrollHeight', { configurable: true, get: () => size.rows });
      const table = () => root.querySelector('table')!;
      const resize = async (target: Element, change: Partial<typeof size>) => {
        Object.assign(size, change);
        observers.filter(o => o.targets.has(target)).forEach(o => o.run());
        await fixture.whenStable();
      };
      await resize(table(), {});
      const now = () => [table().tHead!.classList.contains('sticky'), table().tBodies[0].style.getPropertyValue('--list-head')];
      return { fixture, body, table, resize, now };
    };

    beforeEach(() => {
      observers = [];
      vi.stubGlobal('ResizeObserver', class {
        private readonly entry: (typeof observers)[number];
        constructor(run: () => void) {
          this.entry = { run, targets: new Set() };
          observers.push(this.entry);
        }
        observe(target: Element) { this.entry.targets.add(target); }
        unobserve(target: Element) { this.entry.targets.delete(target); }
        disconnect() { this.entry.targets.clear(); }
      });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('has its height kept free above the controls in the rows', async () => {
      const { body, table, resize, now } = await setUp(88, 600);
      expect(now()).toEqual([true, '88px']);
      await resize(table(), { heading: 40 });
      expect(now()).toEqual([true, '40px']);
      expect(table().tBodies[0].className).toContain('scroll-mt-[calc(var(--list-head,2.5rem)+1.25rem)]');
      expect(table().tBodies[0].className).toContain('scroll-mb-5');
      expect(table().tHead!.className + body.className).not.toMatch(/scroll-m[tb]/);
    });

    it('scrolls away when it takes more than half the list', async () => {
      const { body, table, resize, now } = await setUp(130, 260);
      expect(now()).toEqual([true, '130px']);
      await resize(table(), { heading: 131 });
      expect(now()).toEqual([false, '0px']);
      await resize(body, { area: 600 });
      expect(now()).toEqual([true, '131px']);
    });

    // In a low or narrow window the page scrolls, and the row goes with it.
    // Space kept free there would push a control out at the other side.
    it('needs no space where the list is as high as its rows', async () => {
      const { table, resize, now } = await setUp(232, 600);
      expect(now()).toEqual([true, '232px']);
      await resize(table(), { area: 2000 });
      expect(now()).toEqual([true, '0px']);
    });

    it('is watched in the table on show', async () => {
      const { fixture, table, resize, now } = await setUp(40, 600);
      const before = table();
      const viewMode = signal<'card' | 'table'>('card');
      fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode };
      await fixture.whenStable();
      expect(table()).toBeNull();
      viewMode.set('table');
      await fixture.whenStable();
      expect(table()).not.toBe(before);
      expect(observers.some(o => o.targets.has(before))).toBe(false);
      await resize(table(), { heading: 64 });
      expect(now()).toEqual([true, '64px']);
    });
  });

  // Two links in one cell can have the same text: an app's org and space
  // are both "e2e". A label read before each by screen readers only tells
  // them apart (WCAG 2.4.4); the visible text stays at the end of the name.
  it('reads a compound segment label before its text, for screen readers only', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { header: 'Name', render: r => r.name },
        {
          header: 'Org/Space', kind: 'compound', render: () => '',
          compound: () => [
            { text: 'e2e', link: ['/org'], label: 'Organization' },
            { text: 'e2e', link: ['/space'], label: 'Space' },
          ],
        },
      ],
    };
    await fixture.whenStable();
    const links = [...fixture.nativeElement.querySelector('tbody tr').querySelectorAll('td a')].filter((a: HTMLElement) => a.textContent?.includes('e2e'));
    expect(links.map((a: HTMLElement) => a.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Organization e2e', 'Space e2e']);
    expect(links[0].querySelector('.sr-only')?.textContent?.trim()).toBe('Organization');
  });

  // Links stacked in one cell were 17.5 px tall and touching: each line is
  // now 24 px tall, the WCAG 2.5.8 minimum for a target.
  it('gives each stacked compound line a 24 px line height', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { header: 'Name', render: r => r.name },
        { header: 'Org/Space', kind: 'compound', render: () => '', compound: () => [{ text: 'a', link: ['/a'] }, { text: 'b', link: ['/b'] }] },
      ],
    };
    await fixture.whenStable();
    const stack = fixture.nativeElement.querySelector('tbody tr td a')!.parentElement as HTMLElement;
    expect(stack.classList.contains('leading-6')).toBe(true);
  });

  // A card cut its values off with an ellipsis, and the rest was only in a
  // mouse tooltip (WCAG 1.4.4, 1.4.10, 1.4.12). Nothing in a card cuts text
  // off now, which also leaves a link's focus outline whole (2.4.7) and its
  // target on screen (2.5.8).
  it('wraps the title and the values in a card', async () => {
    const fixture = TestBed.createComponent(Host);
    const show = async (columns: SignalListColumn<{ name: string }>[]) => {
      fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card'), columns };
      await fixture.whenStable();
      return fixture.nativeElement.querySelector('[data-test="card"]') as HTMLElement;
    };
    const link = (r: { name: string }) => ['/name', r.name];
    const address = (r: { name: string }) => `https://${r.name}`;
    const render = (r: { name: string }) => r.name;
    const cards: SignalListColumn<{ name: string }>[][] = [
      [{ header: 'Name', kind: 'link', render, link }, { header: 'Owner', kind: 'link', render, link }, { header: 'File', render }],
      [{ header: 'Route', render, externalLink: address }, { header: 'Also', render, externalLink: address }],
      [{ header: 'Name', render, open: () => undefined }, { header: 'Also', render, open: () => undefined }],
      [{ header: 'Name', render }, { header: 'Apps', kind: 'compound', render, compound: r => [{ text: r.name, link: link(r) }, { text: r.name }] }],
    ];
    for (const columns of cards) {
      const card = await show(columns);
      expect(card.textContent).toContain('one');
      expect([...card.querySelectorAll('.truncate')].map(e => e.outerHTML.slice(0, 120))).toEqual([]);
      const texts = [...card.querySelectorAll('.wrap-anywhere')].map(e => e.textContent?.trim());
      expect(texts.length, columns[0].header).toBeGreaterThanOrEqual(2);
    }
  });

  // WCAG 2.5.8: beside a value, in a table cell or a card row, the 14 px
  // copy button sat 4 px from the value's link, so its 24 px spacing circle
  // cut into the link (offset 22 px). 6 px leaves 13 px from its centre.
  it('spaces the copy button from the value beside it', async () => {
    const fixture = TestBed.createComponent(Host);
    const columns = [
      { header: 'Name', render: (r: { name: string }) => r.name },
      { header: 'Route', render: (r: { name: string }) => r.name, copyValue: (r: { name: string }) => r.name,
        externalLink: (r: { name: string }) => `https://${r.name}` },
    ];
    fixture.componentInstance.config = { ...fixture.componentInstance.config, columns };
    await fixture.whenStable();
    const inTable = fixture.nativeElement.querySelector('[data-test="row"] [data-test="copy-value"]') as HTMLElement;
    expect(inTable.classList.contains('mr-1.5')).toBe(true);

    fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
    await fixture.whenStable();
    const inCard = [...fixture.nativeElement.querySelectorAll('[data-test="card"] [data-test="copy-value"]')] as HTMLElement[];
    expect(inCard.length).toBeGreaterThan(0);
    for (const c of inCard) {
      expect(c.classList.contains('mr-1.5')).toBe(true);
    }
  });

  // WCAG 2.1.1 / 4.1.2: RouterLink on a card or a row made it a tab stop
  // with no role, and Enter did nothing there. The link it mirrors is in
  // the card or row and is the keyboard route; the card-wide click is a
  // mouse convenience.
  it('keeps a clickable card or row out of the tab order', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      viewMode: signal<'table' | 'card'>('card'),
      columns: [
        { header: 'Name', kind: 'link', render: r => r.name, link: r => ['/name', r.name] },
      ],
    };
    await fixture.whenStable();
    const card = fixture.nativeElement.querySelector('[data-test="card"]') as HTMLElement;
    expect(card.getAttribute('tabindex')).toBe('-1');
    expect(card.querySelector('a')!.hasAttribute('tabindex')).toBe(false);

    fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('table') };
    await fixture.whenStable();
    const row = fixture.nativeElement.querySelector('[data-test="row"]') as HTMLElement;
    expect(row.getAttribute('tabindex')).toBe('-1');
    expect(row.querySelector('a')!.hasAttribute('tabindex')).toBe(false);
  });

  // WCAG 2.5.8: the copy button (14 px) and the select checkbox (16 px) are
  // under 24 px, so they pass by spacing: a 24 px circle on each must not
  // touch the next control. Side by side with 2-4 px between them, the
  // circles cut into the star. A 6 px gap between every control in the
  // card header leaves 13-14 px from each small control's centre to its
  // neighbour.
  it('spaces the card header controls so the small ones pass by spacing', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      viewMode: signal<'table' | 'card'>('card'),
      columns: [
        { header: 'Name', render: r => r.name, copyValue: r => r.name },
        { header: '', kind: 'favorite', render: () => '', favorite: { keys: signal(new Set<string>()), toggle: () => {} } },
        { header: 'Pick', key: 'pick', kind: 'checkbox', render: () => '', checkbox: { selectedKeys: signal(new Set<string>()) } },
        { header: '', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => {} }] },
      ],
    };
    await fixture.whenStable();
    const card = fixture.nativeElement.querySelector('[data-test="card"]') as HTMLElement;
    const star = card.querySelector('[data-test="favorite-star"]') as HTMLElement;
    const cluster = star.parentElement as HTMLElement;
    const controls = [...cluster.children] as HTMLElement[];
    expect(controls.map(c => c.getAttribute('data-test') ?? c.firstElementChild?.getAttribute('data-test')))
      .toEqual(['copy-value', 'favorite-star', 'card-select-checkbox', 'row-actions']);
    expect(cluster.classList.contains('gap-1.5')).toBe(true);
    for (const c of controls) {
      expect([...c.classList].filter(k => /^-?m[xlr]?-/.test(k)), c.outerHTML.slice(0, 80)).toEqual([]);
    }
  });

  // WCAG 2.1.1: a list body that scrolls must be reachable by keyboard so
  // the arrow keys can scroll it, also when its rows hold nothing
  // focusable (feature flags, buildpacks). A body that fits gets no tab
  // stop.
  it('makes the list body a tab stop only while it scrolls', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const body = fixture.nativeElement.querySelector('[data-test="scroll-body"]') as HTMLElement;
    const size = (scrollHeight: number) => {
      Object.defineProperty(body, 'clientHeight', { configurable: true, value: 100 });
      Object.defineProperty(body, 'scrollHeight', { configurable: true, value: scrollHeight });
      body.dispatchEvent(new Event('scroll'));
    };
    expect(body.hasAttribute('tabindex')).toBe(false);

    expect(body.hasAttribute('role')).toBe(false);

    size(500);
    await fixture.whenStable();
    expect(body.getAttribute('tabindex')).toBe('0');
    // A Tab stop says what it is: a region named after the list's rows.
    expect(body.getAttribute('role')).toBe('region');
    expect(body.getAttribute('aria-label')).toBe('item list');

    size(100);
    await fixture.whenStable();
    expect(body.hasAttribute('tabindex')).toBe(false);
    expect(body.hasAttribute('role')).toBe(false);
    expect(body.hasAttribute('aria-label')).toBe(false);
  });

  describe('row-action menu and the Escape key', () => {
    async function withActions() {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        columns: [
          { header: 'Name', render: r => r.name },
          { header: '', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => {} }] },
        ],
      };
      await fixture.whenStable();
      return fixture;
    }
    const menu = (el: HTMLElement) => el.querySelector('[data-test="row-actions-menu"]');
    const escape = (target: EventTarget) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // The popup is a plain group of buttons, Tab moves through it and it
    // has no arrow keys, so it is not a menu: aria-haspopup="menu" told a
    // screen reader to expect one (WCAG 4.1.2). The button shows and hides
    // the group, and says whether it is open.
    it('presents the actions button as a show/hide button, not a menu button', async () => {
      const fixture = await withActions();
      const kebab = fixture.nativeElement.querySelector('[data-test="row-actions"]') as HTMLButtonElement;
      expect(kebab.hasAttribute('aria-haspopup')).toBe(false);
      expect(kebab.getAttribute('aria-expanded')).toBe('false');
      kebab.click();
      await fixture.whenStable();
      expect(kebab.getAttribute('aria-expanded')).toBe('true');
    });

    // The checklist popup listens for the same document click; a second
    // listener for one host event was dropped, so only Escape closed the menu.
    it('closes the open menu on a click outside it', async () => {
      const fixture = await withActions();
      (fixture.nativeElement.querySelector('[data-test="row-actions"]') as HTMLButtonElement).click();
      await fixture.whenStable();
      expect(menu(fixture.nativeElement)).not.toBeNull();

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await fixture.whenStable();
      expect(menu(fixture.nativeElement)).toBeNull();
    });

    it('closes the open menu and returns focus to its kebab button', async () => {
      const fixture = await withActions();
      const kebab = fixture.nativeElement.querySelector('[data-test="row-actions"]') as HTMLButtonElement;
      kebab.click();
      await fixture.whenStable();
      // A keyboard user is inside the menu when they press Escape.
      const item = menu(fixture.nativeElement)!.querySelector('[data-test="row-action-Delete"]') as HTMLButtonElement;
      item.focus();

      escape(item);
      await fixture.whenStable();

      expect(menu(fixture.nativeElement)).toBeNull();
      expect(kebab.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(kebab);
    });

    // Dialogs and the side panel close on any Escape that reaches the
    // document. With the menu open, one press must close only the menu.
    it('keeps the Escape that closes the menu from reaching the document', async () => {
      const fixture = await withActions();
      const kebab = fixture.nativeElement.querySelector('[data-test="row-actions"]') as HTMLButtonElement;
      kebab.click();
      await fixture.whenStable();
      const item = menu(fixture.nativeElement)!.querySelector('[data-test="row-action-Delete"]') as HTMLButtonElement;
      item.focus();
      const reachedDocument = vi.fn();
      document.addEventListener('keydown', reachedDocument);
      try {
        escape(item);
        await fixture.whenStable();
        expect(menu(fixture.nativeElement)).toBeNull();
        expect(reachedDocument).not.toHaveBeenCalled();

        // With nothing open, Escape is not the list's to keep.
        escape(kebab);
        expect(reachedDocument).toHaveBeenCalledTimes(1);
      } finally {
        document.removeEventListener('keydown', reachedDocument);
      }
    });

    // A dialog an action opens hands focus back, when it closes, to what had
    // focus when it opened. The menu item that was pressed is gone by then,
    // so the action must start with focus on the kebab, not on the item.
    it('runs an action with focus on its kebab, for a dialog to hand focus back to', async () => {
      const fixture = TestBed.createComponent(Host);
      let focusedAtInvoke: Element | null = null;
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        columns: [
          { header: 'Name', render: r => r.name },
          { header: '', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => { focusedAtInvoke = document.activeElement; } }] },
        ],
      };
      await fixture.whenStable();
      const kebab = fixture.nativeElement.querySelector('[data-test="row-actions"]') as HTMLButtonElement;
      kebab.click();
      await fixture.whenStable();
      const item = menu(fixture.nativeElement)!.querySelector('[data-test="row-action-Delete"]') as HTMLButtonElement;
      item.focus();

      item.click();
      await fixture.whenStable();

      expect(focusedAtInvoke).toBe(kebab);
      expect(menu(fixture.nativeElement)).toBeNull();
    });

    it('does nothing, and leaves focus alone, when no menu is open', async () => {
      const fixture = await withActions();
      const refresh = fixture.nativeElement.querySelector('[data-test="refresh"]') as HTMLButtonElement;
      refresh.focus();

      escape(refresh);
      await fixture.whenStable();

      expect(menu(fixture.nativeElement)).toBeNull();
      expect(document.activeElement).toBe(refresh);
    });
  });

  it('swaps the refresh button into the refreshing-state indicator when items present and isAnyLoading is true', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = { ...fixture.componentInstance.config, isAnyLoading: signal(true).asReadonly() };
    await fixture.whenStable();
    // The same button toggles from data-test="refresh" → data-test="refresh-loading"
    // (and from refresh icon → spinner) when a reload is mid-flight against
    // a populated table — no separate row, no layout shift.
    expect(fixture.nativeElement.querySelector('[data-test="refresh"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="refresh-loading"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="refresh-loading"] app-busy')).not.toBeNull();
  });

  it('shows the refresh icon (not spinner) when not loading', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="refresh"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="refresh-loading"]')).toBeNull();
  });

  it('drives the spinner from invokeRefresh even when isAnyLoading stays false', async () => {
    // Many config services wire isAnyLoading to !hasLoadedOnce() which is
    // permanently false after the first load. The internal isRefreshing
    // signal — flipped by invokeRefresh — is what keeps the spinner alive
    // across subsequent refresh clicks.
    let resolveRefresh!: () => void;
    const refreshPromise = new Promise<void>(r => { resolveRefresh = r; });
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      onRefresh: () => refreshPromise,
    };
    await fixture.whenStable();
    const component = fixture.debugElement.children[0].componentInstance as SignalListComponent<{ name: string }>;

    expect(fixture.nativeElement.querySelector('[data-test="refresh"]')).not.toBeNull();
    const result = component.invokeRefresh();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="refresh-loading"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="refresh-loading"] app-busy')).not.toBeNull();

    resolveRefresh();
    await result;
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="refresh"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="refresh-loading"]')).toBeNull();
  });

  it('renders the full loading indicator when no items and isAnyLoading is true', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      totalFilteredResults: signal(0).asReadonly(),
      isAnyLoading: signal(true).asReadonly(),
    };
    await fixture.whenStable();
    // Empty + loading: show prominent centered spinner
    expect(fixture.nativeElement.querySelector('[data-test="loading"]')).not.toBeNull();
  });

  it('renders the empty state when totalFilteredResults is 0', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      totalFilteredResults: signal(0).asReadonly(),
    };
    await fixture.whenStable();
    const empty = fixture.nativeElement.querySelector('[data-test="empty"]');
    expect(empty).not.toBeNull();
    expect(empty.textContent).toContain('There are no items');
  });

  it('renders the failed-load state with a working Retry button when empty and errored (#5577)', async () => {
    const onRefresh = vi.fn();
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      totalFilteredResults: signal(0).asReadonly(),
      errorsByCnsi: signal(new Map<string, unknown>([['cnsi-1', new Error('boom')]])).asReadonly(),
      errorMessage: 'Failed to load organizations',
      onRefresh,
    };
    await fixture.whenStable();
    // Failed-load state replaces the plain empty state...
    expect(fixture.nativeElement.querySelector('[data-test="empty"]')).toBeNull();
    const errorState = fixture.nativeElement.querySelector('[data-test="empty-error"]');
    expect(errorState).not.toBeNull();
    expect(errorState.textContent).toContain('Failed to load organizations');
    // ...and its Retry button drives the same refresh handler as the toolbar.
    const retry = fixture.nativeElement.querySelector('[data-test="empty-error-retry"]');
    expect(retry).not.toBeNull();
    retry.click();
    await fixture.whenStable();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('names each failing endpoint in the error banner, by name when it is known', async () => {
    seedEndpointsDataService([{ guid: 'cnsi-1', name: 'prod-cf' } as EndpointModel]);
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      errorsByCnsi: signal(new Map<string, unknown>([['cnsi-1', new Error('boom')], ['cnsi-gone', new Error('boom')]])).asReadonly(),
    };
    await fixture.whenStable();
    const lines = [...fixture.nativeElement.querySelectorAll('[data-test="errors"] > div')]
      .map((d: Element) => d.textContent!.trim());
    expect(lines).toEqual(['prod-cf: failed to load', 'cnsi-gone: failed to load']);
    // The fixed red shades are 4.4:1 and do not follow dark mode (#4166);
    // the theme's alert tokens do both.
    const banner: HTMLElement = fixture.nativeElement.querySelector('[data-test="errors"]');
    expect(banner.className).toContain('bg-[var(--danger-bg)]');
    expect(banner.className).toContain('text-[var(--danger-text)]');
  });

  it('shows the failed-load reason from errorDetail and follows its changes', async () => {
    const detail = signal<string | undefined>('Error proxying request: dial tcp: i/o timeout');
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      totalFilteredResults: signal(0).asReadonly(),
      errorsByCnsi: signal(new Map<string, unknown>([['cnsi-1', new Error('boom')]])).asReadonly(),
      errorDetail: detail.asReadonly(),
    };
    await fixture.whenStable();
    const reason = () => fixture.nativeElement.querySelector('[data-test="empty-error-detail"]');
    expect(reason()?.textContent.trim()).toBe('Error proxying request: dial tcp: i/o timeout');

    detail.set('401 Unauthorized');
    await fixture.whenStable();
    expect(reason()?.textContent.trim()).toBe('401 Unauthorized');

    detail.set(undefined);
    await fixture.whenStable();
    expect(reason()).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="empty-error"]')).not.toBeNull();
  });

  it('prefers the plain empty state when empty without errors', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      totalFilteredResults: signal(0).asReadonly(),
    };
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="empty-error"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="empty"]')).not.toBeNull();
  });

  it('resets pageIndex to 0 when page size changes', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.pageIndex.set(3);
    await fixture.whenStable();
    const component = fixture.debugElement.children[0].componentInstance as SignalListComponent<{ name: string }>;
    component.onPageSizeChange('20');
    expect(fixture.componentInstance.pageSize()).toBe(20);
    expect(fixture.componentInstance.pageIndex()).toBe(0);
  });

  describe('"All" page size (-1)', () => {
    function componentWith(fixture: ReturnType<typeof TestBed.createComponent<Host>>) {
      return fixture.debugElement.children[0].componentInstance as SignalListComponent<{ name: string }>;
    }

    it('appends All (-1) to card-mode options and labels it', async () => {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.pageSize.set(6);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode: signal<'table' | 'card'>('card'),
        pageSizeOptions: { table: [10, 25], card: [6, 12] },
      };
      await fixture.whenStable();
      const component = componentWith(fixture);
      expect(component.pageSizeOptions()).toEqual([6, 12, -1]);
      expect(component.pageSizeLabel(-1)).toBe('All');
      expect(component.pageSizeLabel(12)).toBe('12');
    });

    // A list whose size is not one of the choices (API Keys: 10 of
    // 5/20/50/80) showed "5" while paging by 10.
    it('offers the current page size when it is not one of the choices', async () => {
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();
      expect(componentWith(fixture).pageSizeOptions()).toEqual([5, 10, 20, 50, 80]);
      const select = fixture.nativeElement.querySelector('select[aria-label="Items per page"]') as HTMLSelectElement;
      expect(select.selectedOptions[0].textContent?.trim()).toBe('10');
    });

    it('keeps All last when adding the current size', async () => {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode: signal<'table' | 'card'>('card'),
        pageSizeOptions: { table: [10, 25], card: [6, 12] },
      };
      await fixture.whenStable();
      expect(componentWith(fixture).pageSizeOptions()).toEqual([6, 10, 12, -1]);
    });

    it('does not add All to table-mode options', async () => {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode: signal<'table' | 'card'>('table'),
        pageSizeOptions: { table: [10, 25], card: [6, 12] },
      };
      await fixture.whenStable();
      expect(componentWith(fixture).pageSizeOptions()).toEqual([10, 25]);
    });

    it('accepts -1 from the select and reports the full range', async () => {
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.pageIndex.set(2);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.onPageSizeChange('-1');
      expect(fixture.componentInstance.pageSize()).toBe(-1);
      expect(fixture.componentInstance.pageIndex()).toBe(0);
      expect(component.rangeText()).toBe('1 – 2 of 2');
    });

    it('still rejects zero and garbage page sizes', async () => {
      const fixture = TestBed.createComponent(Host);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.onPageSizeChange('0');
      component.onPageSizeChange('bogus');
      expect(fixture.componentInstance.pageSize()).toBe(10);
    });

    // #5670: pageIndex persists across navigation, so it can point past the
    // end of the current data set. The pager must describe (and navigate
    // from) the clamped page — the raw index produced "85 – 1 of 1" over a
    // one-row list.
    describe('stale out-of-range pageIndex', () => {
      async function staleFixture() {
        const fixture = TestBed.createComponent(Host);
        fixture.componentInstance.pageIndex.set(14);
        fixture.componentInstance.pageSize.set(6);
        fixture.componentInstance.config = {
          ...fixture.componentInstance.config,
          totalFilteredResults: signal(1).asReadonly(),
          totalPages: signal(1).asReadonly(),
        };
        await fixture.whenStable();
        return fixture;
      }

      it('range label describes the clamped page, not the stale index', async () => {
        const fixture = await staleFixture();
        expect(componentWith(fixture).rangeText()).toBe('1 – 1 of 1');
      });

      it('clamps effectivePageIndex and disables prev/next on the only page', async () => {
        const fixture = await staleFixture();
        expect(componentWith(fixture).effectivePageIndex()).toBe(0);
        expect(isOff(fixture.nativeElement.querySelector('[title="Previous page"]'))).toBe(true);
        expect(isOff(fixture.nativeElement.querySelector('[title="Next page"]'))).toBe(true);
      });
    });

    // #5670: changing the text filter redefines the result set, so the
    // pager returns to page 1 — matching the dropdown/sort/filter-field
    // behaviour. Staying mid-list showed a filtered set's last page and
    // hid matches that sort earlier.
    it('typing in the name filter resets pageIndex to 0', async () => {
      const fixture = TestBed.createComponent(Host);
      const nameFilter = signal('');
      fixture.componentInstance.config = { ...fixture.componentInstance.config, nameFilter };
      fixture.componentInstance.pageIndex.set(3);
      await fixture.whenStable();
      componentWith(fixture).onNameFilterChange('cf');
      expect(nameFilter()).toBe('cf');
      expect(fixture.componentInstance.pageIndex()).toBe(0);
    });

    // Filtering is a detour, not a destination: entering the filter saves
    // the unfiltered position and erasing it restores it, so a user who
    // filters from page 2 lands back on page 2 — even after paging within
    // the filtered results.
    it('erasing the filter restores the pre-filter page', async () => {
      const fixture = TestBed.createComponent(Host);
      const nameFilter = signal('');
      fixture.componentInstance.config = { ...fixture.componentInstance.config, nameFilter };
      fixture.componentInstance.pageIndex.set(2);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.onNameFilterChange('cf');
      expect(fixture.componentInstance.pageIndex()).toBe(0);
      fixture.componentInstance.pageIndex.set(1); // page within filtered results
      component.onNameFilterChange('');
      expect(fixture.componentInstance.pageIndex()).toBe(2);
    });

    it('erasing a filter that was never entered stays on page 0', async () => {
      const fixture = TestBed.createComponent(Host);
      const nameFilter = signal('');
      fixture.componentInstance.config = { ...fixture.componentInstance.config, nameFilter };
      await fixture.whenStable();
      componentWith(fixture).onNameFilterChange('');
      expect(fixture.componentInstance.pageIndex()).toBe(0);
    });

    it('does not snap All away when switching to card view', async () => {
      // Regression: setViewMode must validate against the effective card
      // options (which include -1), not the raw config list — otherwise a
      // per-view remembered "All" is destroyed on return to card view.
      const fixture = TestBed.createComponent(Host);
      const viewMode = signal<'table' | 'card'>('table');
      fixture.componentInstance.pageSize.set(-1);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode,
        pageSizeOptions: { table: [10, 25], card: [6, 12] },
      };
      await fixture.whenStable();
      componentWith(fixture).setViewMode('card');
      expect(fixture.componentInstance.pageSize()).toBe(-1);
    });

    it('snaps All back to a concrete size when switching to table view', async () => {
      const fixture = TestBed.createComponent(Host);
      const viewMode = signal<'table' | 'card'>('card');
      fixture.componentInstance.pageSize.set(-1);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode,
        pageSizeOptions: { table: [10, 25], card: [6, 12] },
      };
      await fixture.whenStable();
      componentWith(fixture).setViewMode('table');
      expect(fixture.componentInstance.pageSize()).toBe(10);
    });
  });

  it('renders a filter dropdown per config.filterDropdowns entry', async () => {
    const fixture = TestBed.createComponent(Host);
    const selected = signal<string | null>(null);
    const options = signal<SignalListDropdownOption[]>([
      { label: 'All', value: null },
      { label: 'CF-1', value: 'cf-1' },
      { label: 'CF-2', value: 'cf-2' },
    ]);
    const dropdown: SignalListDropdown = {
      label: 'Cloud Foundry',
      options: options.asReadonly(),
      selected,
    };
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      filterDropdowns: [dropdown],
    };
    await fixture.whenStable();
    const ddEl = fixture.nativeElement.querySelector('[data-test="dropdown-Cloud Foundry"]');
    expect(ddEl).not.toBeNull();
    const opts = ddEl.querySelectorAll('option');
    expect(opts.length).toBe(3);
    expect(opts[0].textContent).toContain('All');
    expect(opts[1].textContent).toContain('CF-1');
  });

  it('renders a filter toggle as a checkbox only while it applies', async () => {
    const fixture = TestBed.createComponent(Host);
    const checked = signal(false);
    const visible = signal(false);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      filterToggles: [{ label: 'Match by name', checked, set: (on: boolean) => checked.set(on), visible }],
    };
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="filter-toggle"]')).toBeNull();
    visible.set(true);
    await fixture.whenStable();
    const box = fixture.nativeElement.querySelector('[data-test="filter-toggle"] input') as HTMLInputElement;
    expect(box.closest('label')!.textContent).toContain('Match by name');
    box.click();
    await fixture.whenStable();
    expect(checked()).toBe(true);
  });

  it('renders a Clear button when config.onClear is provided', async () => {
    const fixture = TestBed.createComponent(Host);
    const nameFilter = signal('');
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      nameFilter,
      onClear: () => { /* no-op */ },
    };
    await fixture.whenStable();
    const btn = fixture.nativeElement.querySelector('[data-test="clear-filters"]');
    expect(btn).not.toBeNull();
    // Disabled when no filter is active.
    expect(isOff(btn)).toBe(true);
    // Setting nameFilter to a non-empty string activates the button.
    nameFilter.set('foo');
    await fixture.whenStable();
    expect(isOn(btn)).toBe(true);
  });

  it('clicking the Clear button invokes config.onClear', async () => {
    const fixture = TestBed.createComponent(Host);
    const onClear = vi.fn();
    const nameFilter = signal('foo');
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      nameFilter,
      onClear,
    };
    await fixture.whenStable();
    const btn = fixture.nativeElement.querySelector('[data-test="clear-filters"]');
    btn.click();
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('Clear button is enabled when a dropdown has a non-null selection', async () => {
    const fixture = TestBed.createComponent(Host);
    const selected = signal<string | null>('cf-1');
    const dropdown: SignalListDropdown = {
      label: 'CF',
      options: signal([]).asReadonly(),
      selected,
    };
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      filterDropdowns: [dropdown],
      onClear: () => { /* no-op */ },
    };
    await fixture.whenStable();
    const btn = fixture.nativeElement.querySelector('[data-test="clear-filters"]');
    expect(isOn(btn)).toBe(true);
    selected.set(null);
    await fixture.whenStable();
    expect(isOff(btn)).toBe(true);
  });

  it('Clear button is enabled when a filterMultis selection is non-null (narrowed or explicitly empty)', async () => {
    const fixture = TestBed.createComponent(Host);
    const selected = signal<string[] | null>(null);
    const fm: SignalListMultiFilter = {
      field: 'name',
      options: signal(['a', 'b']).asReadonly(),
      selected,
    };
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      filterMultis: [fm],
      onClear: () => { /* no-op */ },
    };
    await fixture.whenStable();
    const btn = fixture.nativeElement.querySelector('[data-test="clear-filters"]');
    expect(isOff(btn)).toBe(true);
    selected.set(['a']);
    await fixture.whenStable();
    expect(isOn(btn)).toBe(true);
    selected.set([]);
    await fixture.whenStable();
    expect(isOn(btn)).toBe(true);
    selected.set(null);
    await fixture.whenStable();
    expect(isOff(btn)).toBe(true);
  });

  // Note: SignalListConfig.headerActions was removed (see commit
  // "Sweep remaining headerActions consumers; remove the field"). The
  // 7 tests that asserted on header-action rendering, visibility,
  // disabled state, click handling, and accent styling were dropped
  // along with the field. The replacement page-level "+ Add" pattern
  // is now driven by ListSubNavComponent and tested per-consumer.

  it('onDropdownChange updates selected and resets pageIndex', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.pageIndex.set(4);
    await fixture.whenStable();
    const component = fixture.debugElement.children[0].componentInstance as SignalListComponent<{ name: string }>;
    const selected = signal<string | null>(null);
    const dropdown: SignalListDropdown = {
      label: 'CF',
      options: signal([]).asReadonly(),
      selected,
    };
    component.onDropdownChange(dropdown, 'cf-1');
    expect(selected()).toBe('cf-1');
    expect(fixture.componentInstance.pageIndex()).toBe(0);
    component.onDropdownChange(dropdown, '');
    expect(selected()).toBeNull();
  });

  // Compound-cell maxVisible / collapse-expand. The motivating scenario:
  // an admin user with thousands of space role grants overflowed the row
  // and pushed the username out of the viewport (see
  // project_signallist_row_overflow.md). The cap renders a fixed number
  // of segments + a "…and N more" affordance that toggles to show all.
  it('caps compound-cell segments to maxVisible and expands on click', async () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class CompoundHost {
      private segments = Array.from({ length: 10 }, (_, i) => ({ text: `seg-${i}` }));
      items = signal([{ name: 'admin' }]);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', render: r => r.name },
          {
            header: 'Roles',
            kind: 'compound',
            render: () => 'roles-text',
            compound: () => this.segments,
            maxVisible: 3,
            collapsedLabel: (n: number) => `…and ${n} more roles`,
          },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    const fixture = TestBed.createComponent(CompoundHost);
    await fixture.whenStable();

    // Compound cell — only the first 3 segments visible.
    const cell = fixture.nativeElement.querySelectorAll('td')[1] as HTMLElement;
    expect(cell.textContent).toContain('seg-0');
    expect(cell.textContent).toContain('seg-2');
    expect(cell.textContent).not.toContain('seg-3');
    expect(cell.textContent).not.toContain('seg-9');

    // Affordance present and uses the custom collapsedLabel.
    const expandBtn = cell.querySelector('[data-test="compound-expand"]') as HTMLButtonElement;
    expect(expandBtn).not.toBeNull();
    expect(expandBtn.textContent).toContain('…and 7 more roles');

    // Click expands.
    expandBtn.click();
    await fixture.whenStable();
    expect(cell.textContent).toContain('seg-9');
    const collapseBtn = cell.querySelector('[data-test="compound-collapse"]') as HTMLButtonElement;
    expect(collapseBtn).not.toBeNull();
    expect(collapseBtn.textContent).toContain('…show fewer');
    expect(cell.querySelector('[data-test="compound-expand"]')).toBeNull();

    // Click again collapses back to 3.
    collapseBtn.click();
    await fixture.whenStable();
    expect(cell.textContent).not.toContain('seg-9');
    expect(cell.querySelector('[data-test="compound-expand"]')).not.toBeNull();
    expect(cell.querySelector('[data-test="compound-collapse"]')).toBeNull();
  });

  it('renders all segments when count is at or below maxVisible (no affordance)', async () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class SmallHost {
      items = signal([{ name: 'a' }]);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', render: r => r.name },
          {
            header: 'Roles',
            kind: 'compound',
            render: () => 'roles',
            compound: () => [{ text: 'one' }, { text: 'two' }],
            maxVisible: 5,
          },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }
    const fixture = TestBed.createComponent(SmallHost);
    await fixture.whenStable();
    const cell = fixture.nativeElement.querySelectorAll('td')[1] as HTMLElement;
    expect(cell.textContent).toContain('one');
    expect(cell.textContent).toContain('two');
    expect(cell.querySelector('[data-test="compound-expand"]')).toBeNull();
    expect(cell.querySelector('[data-test="compound-collapse"]')).toBeNull();
  });

  it('renders all segments when maxVisible is unset (zero behavior change for existing pages)', async () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class UncappedHost {
      items = signal([{ name: 'a' }]);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', render: r => r.name },
          {
            header: 'Roles',
            kind: 'compound',
            render: () => 'roles',
            compound: () => Array.from({ length: 50 }, (_, i) => ({ text: `s${i}` })),
          },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }
    const fixture = TestBed.createComponent(UncappedHost);
    await fixture.whenStable();
    const cell = fixture.nativeElement.querySelectorAll('td')[1] as HTMLElement;
    expect(cell.textContent).toContain('s0');
    expect(cell.textContent).toContain('s49');
    expect(cell.querySelector('[data-test="compound-expand"]')).toBeNull();
  });

  it('compound expansion is independent across two compound columns on the same row', async () => {
    // Two compound columns on the same row both overflow. Expanding one
    // must not expand the other — keying is by (rowKey, columnKey).
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class TwoCompoundHost {
      items = signal([{ name: 'admin' }]);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', render: r => r.name },
          {
            header: 'Orgs', key: 'orgs',
            kind: 'compound',
            render: () => 'orgs',
            compound: () => Array.from({ length: 6 }, (_, i) => ({ text: `org-${i}` })),
            maxVisible: 2,
          },
          {
            header: 'Spaces', key: 'spaces',
            kind: 'compound',
            render: () => 'spaces',
            compound: () => Array.from({ length: 6 }, (_, i) => ({ text: `sp-${i}` })),
            maxVisible: 2,
          },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }
    const fixture = TestBed.createComponent(TwoCompoundHost);
    await fixture.whenStable();

    const cells = fixture.nativeElement.querySelectorAll('td');
    const orgsCell = cells[1] as HTMLElement;
    const spacesCell = cells[2] as HTMLElement;

    // Initially both collapsed.
    expect(orgsCell.textContent).not.toContain('org-5');
    expect(spacesCell.textContent).not.toContain('sp-5');

    // Click expand on Orgs only.
    (orgsCell.querySelector('[data-test="compound-expand"]') as HTMLButtonElement).click();
    await fixture.whenStable();

    expect(orgsCell.textContent).toContain('org-5');
    // Spaces should still be collapsed.
    expect(spacesCell.textContent).not.toContain('sp-5');
    expect(spacesCell.querySelector('[data-test="compound-expand"]')).not.toBeNull();
  });

  describe('radio-select column (kind: radio)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class RadioHost {
      items = signal([
        { name: 'one' },
        { name: 'two' },
        { name: 'three-disabled' },
      ]);
      selected = signal<string | null>(null);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(3).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          {
            header: 'Pick', key: 'pick',
            kind: 'radio',
            render: () => '',
            radio: {
              selectedKey: this.selected,
              isDisabled: (r) => r.name === 'three-disabled',
            },
          },
          { header: 'Name', render: r => r.name },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    it('renders one radio input per row', async () => {
      const fixture = TestBed.createComponent(RadioHost);
      await fixture.whenStable();
      const radios = fixture.nativeElement.querySelectorAll('[data-test="row-radio"]');
      expect(radios.length).toBe(3);
    });

    it('clicking a radio writes the row key to the selection signal', async () => {
      const fixture = TestBed.createComponent(RadioHost);
      await fixture.whenStable();
      const radios = fixture.nativeElement.querySelectorAll('[data-test="row-radio"]') as NodeListOf<HTMLInputElement>;
      radios[1].click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected()).toBe('two');
    });

    it('selected row reads checked from the signal', async () => {
      const fixture = TestBed.createComponent(RadioHost);
      fixture.componentInstance.selected.set('one');
      await fixture.whenStable();
      const radios = fixture.nativeElement.querySelectorAll('[data-test="row-radio"]') as NodeListOf<HTMLInputElement>;
      expect(radios[0].checked).toBe(true);
      expect(radios[1].checked).toBe(false);
    });

    it('disabled rows render disabled radio and clicks are no-ops', async () => {
      const fixture = TestBed.createComponent(RadioHost);
      await fixture.whenStable();
      const radios = fixture.nativeElement.querySelectorAll('[data-test="row-radio"]') as NodeListOf<HTMLInputElement>;
      expect(radios[2].disabled).toBe(true);
      radios[2].click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected()).toBe(null);
    });

    it('selecting a different row replaces the previous selection (single-select)', async () => {
      const fixture = TestBed.createComponent(RadioHost);
      await fixture.whenStable();
      const radios = fixture.nativeElement.querySelectorAll('[data-test="row-radio"]') as NodeListOf<HTMLInputElement>;
      radios[0].click();
      await fixture.whenStable();
      radios[1].click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected()).toBe('two');
      expect(radios[0].checked).toBe(false);
      expect(radios[1].checked).toBe(true);
    });
  });

  describe('checkbox-select column (kind: checkbox)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class CheckboxHost {
      items = signal([
        { name: 'one' },
        { name: 'two' },
        { name: 'three-disabled' },
      ]);
      selected = signal<ReadonlySet<string>>(new Set<string>());
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(3).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          {
            header: 'Pick', key: 'pick',
            kind: 'checkbox',
            render: () => '',
            checkbox: {
              selectedKeys: this.selected,
              isDisabled: (r) => r.name === 'three-disabled',
            },
          },
          { header: 'Name', render: r => r.name },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    it('renders one checkbox per row', async () => {
      const fixture = TestBed.createComponent(CheckboxHost);
      await fixture.whenStable();
      const boxes = fixture.nativeElement.querySelectorAll('[data-test="row-checkbox"]');
      expect(boxes.length).toBe(3);
    });

    it('clicking a checkbox adds the row key to the selection set', async () => {
      const fixture = TestBed.createComponent(CheckboxHost);
      await fixture.whenStable();
      const boxes = fixture.nativeElement.querySelectorAll('[data-test="row-checkbox"]') as NodeListOf<HTMLInputElement>;
      boxes[0].click();
      await fixture.whenStable();
      boxes[1].click();
      await fixture.whenStable();
      const selected = fixture.componentInstance.selected();
      expect(selected.has('one')).toBe(true);
      expect(selected.has('two')).toBe(true);
      expect(selected.size).toBe(2);
    });

    it('clicking a selected checkbox removes the row key', async () => {
      const fixture = TestBed.createComponent(CheckboxHost);
      fixture.componentInstance.selected.set(new Set(['one']));
      await fixture.whenStable();
      const boxes = fixture.nativeElement.querySelectorAll('[data-test="row-checkbox"]') as NodeListOf<HTMLInputElement>;
      expect(boxes[0].checked).toBe(true);
      boxes[0].click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected().size).toBe(0);
    });

    it('disabled rows render disabled checkbox and clicks are no-ops', async () => {
      const fixture = TestBed.createComponent(CheckboxHost);
      await fixture.whenStable();
      const boxes = fixture.nativeElement.querySelectorAll('[data-test="row-checkbox"]') as NodeListOf<HTMLInputElement>;
      expect(boxes[2].disabled).toBe(true);
      boxes[2].click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected().has('three-disabled')).toBe(false);
    });
  });

  describe('template column (kind: template)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent, SignalListCellTemplateDirective],
      template: `
        <app-signal-list [config]="config">
          <ng-template appSignalListCell="custom" let-row>
            <span data-test="custom-cell">CUSTOM:{{ row.name }}</span>
          </ng-template>
        </app-signal-list>
      `,
    })
    class TemplateHost {
      items = signal([
        { name: 'one' },
        { name: 'two' },
      ]);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(2).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', render: r => r.name },
          {
            header: 'Custom', key: 'custom',
            kind: 'template',
            templateName: 'custom',
            render: () => '',
          },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    it('renders the named template once per row with the row context', async () => {
      const fixture = TestBed.createComponent(TemplateHost);
      await fixture.whenStable();
      const cells = fixture.nativeElement.querySelectorAll('[data-test="custom-cell"]');
      expect(cells.length).toBe(2);
      expect(cells[0].textContent).toContain('CUSTOM:one');
      expect(cells[1].textContent).toContain('CUSTOM:two');
    });

    it('falls through cleanly when templateName has no matching ng-template', async () => {
      const fixture = TestBed.createComponent(TemplateHost);
      // Mutate config so templateName references a missing template.
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        columns: [
          { header: 'Name', render: r => r.name },
          { header: 'Custom', key: 'custom', kind: 'template', templateName: 'missing', render: () => '' },
        ],
      };
      await fixture.whenStable();
      // Should not throw; missing-template cells just render empty.
      expect(fixture.nativeElement.querySelectorAll('[data-test="custom-cell"]').length).toBe(0);
    });
  });

  // Guard: card view must expose bulk selection in the header cluster, and a
  // leading checkbox column must NOT steal the title slot. Routes list its
  // checkbox column first, which previously blanked the card title (title =
  // columns[0]) and hid the checkbox entirely. These fail if the checkbox
  // stops rendering in the header, or if the title reverts to columns[0].
  describe('card-view bulk select (default renderer, leading checkbox column)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config"></app-signal-list>`,
    })
    class CardBulkHost {
      items = signal([{ name: 'one', guid: 'g-one' }, { name: 'two', guid: 'g-two' }]);
      selected = signal<ReadonlySet<string>>(new Set<string>());
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string; guid: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(2).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: signal(0),
        pageSize: signal(10),
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        viewMode: signal<'table' | 'card'>('card'),
        columns: [
          // Checkbox FIRST — the routes ordering that used to break the title.
          {
            header: 'Pick', key: 'pick', kind: 'checkbox', render: () => '',
            checkbox: { selectedKeys: this.selected },
          },
          { header: 'Name', key: 'name', render: r => r.name, tooltip: r => r.guid },
        ],
        bulkActions: [{ label: 'Delete', run: () => undefined }],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string; guid: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string; guid: string }>) { this.configState.set(value); }
    }

    it('renders the checkbox in the header cluster; selecting drives the bulk bar', async () => {
      const fixture = TestBed.createComponent(CardBulkHost);
      await fixture.whenStable();
      const boxes = fixture.nativeElement
        .querySelectorAll('[data-test="card-select-checkbox"]') as NodeListOf<HTMLInputElement>;
      expect(boxes.length).toBe(2);
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).toBeNull();
      boxes[0].click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected().has('one')).toBe(true);
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).not.toBeNull();
    });

    it('uses the first non-control column as the title (checkbox does not blank it)', async () => {
      const fixture = TestBed.createComponent(CardBulkHost);
      await fixture.whenStable();
      const cards = fixture.nativeElement.querySelectorAll('[data-test="card"]');
      // Title text is the Name column, not the empty checkbox column.
      expect((cards[0] as HTMLElement).textContent).toContain('one');
      // Title tooltip comes from the column's tooltip fn (full guid on hover).
      const title = cards[0].querySelector('span[title]') as HTMLElement;
      expect(title.getAttribute('title')).toBe('g-one');
    });

    it('does not also render the title column as a body detail row', async () => {
      const fixture = TestBed.createComponent(CardBulkHost);
      await fixture.whenStable();
      const card = fixture.nativeElement.querySelector('[data-test="card"]') as HTMLElement;
      // The title column is the header; it must not repeat as a label:value
      // detail row. A doubled title means the suppression missed it.
      const nameOccurrences = (card.textContent!.match(/one/g) ?? []).length;
      expect(nameOccurrences).toBe(1);
    });
  });

  // Guard: while a bulk op is in flight (bulkRunning() === true) the bar shows
  // the "Working…" spinner and disables its action buttons so the user can't
  // double-fire; it clears once the op settles.
  describe('bulk-action bar in-flight spinner (bulkRunning)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config"></app-signal-list>`,
    })
    class BulkRunningHost {
      items = signal([{ name: 'one' }]);
      selected = signal<ReadonlySet<string>>(new Set(['one']));
      running = signal(true);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: signal(0),
        pageSize: signal(10),
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        viewMode: signal<'table' | 'card'>('table'),
        columns: [
          { header: 'Pick', key: 'pick', kind: 'checkbox', render: () => '', checkbox: { selectedKeys: this.selected } },
          { header: 'Name', key: 'name', render: r => r.name },
        ],
        bulkActions: [{ label: 'Delete', run: () => undefined }],
        bulkRunning: this.running,
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    it('shows the spinner and disables actions while running, clears when done', async () => {
      const fixture = TestBed.createComponent(BulkRunningHost);
      await fixture.whenStable();
      const del = () => fixture.nativeElement.querySelector('[data-test="bulk-action-Delete"]') as HTMLButtonElement;
      expect(fixture.nativeElement.querySelector('[data-test="bulk-running"]')).not.toBeNull();
      expect(isOff(del())).toBe(true);

      fixture.componentInstance.running.set(false);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('[data-test="bulk-running"]')).toBeNull();
      expect(isOn(del())).toBe(true);
    });
  });

  describe('external-link column (externalLink)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`,
    })
    class ExtHost {
      items = signal([
        { name: 'with', url: 'https://dash.example/x' },
        { name: 'without', url: '' },
      ]);
      pageIndex = signal(0);
      pageSize = signal(10);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string; url: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(2).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', render: r => r.name },
          {
            header: 'Dashboard', key: 'dashboard', kind: 'link',
            render: r => (r.url ? 'View' : 'None'),
            externalLink: r => r.url || null,
          },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string; url: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string; url: string }>) { this.configState.set(value); }
    }

    it('renders a new-tab external anchor for rows with a url, plain text otherwise', async () => {
      const fixture = TestBed.createComponent(ExtHost);
      await fixture.whenStable();
      const anchor = fixture.nativeElement.querySelector('a[href="https://dash.example/x"]') as HTMLAnchorElement | null;
      expect(anchor).not.toBeNull();
      expect(anchor!.getAttribute('target')).toBe('_blank');
      expect(anchor!.getAttribute('rel')).toContain('noopener');
      expect(anchor!.textContent).toContain('View');
      // Exactly one external anchor (the url-less row renders plain "None").
      expect(fixture.nativeElement.querySelectorAll('a[target="_blank"]').length).toBe(1);
      expect(fixture.nativeElement.textContent).toContain('None');
    });

    it('renders the external anchor in card view too', async () => {
      const fixture = TestBed.createComponent(ExtHost);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode: signal<'table' | 'card'>('card'),
      };
      await fixture.whenStable();
      const anchor = fixture.nativeElement.querySelector('a[href="https://dash.example/x"]') as HTMLAnchorElement | null;
      expect(anchor).not.toBeNull();
      expect(anchor!.getAttribute('target')).toBe('_blank');
      expect(anchor!.textContent).toContain('View');
    });

    // A card's title is its first column. Route lists put the route URL
    // there, so the title has to honour externalLink and copyValue too.
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`,
    })
    class RouteHost {
      items = signal([{ url: 'app.example.com/p' }]);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ url: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: signal(0),
        pageSize: signal(10),
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          {
            header: 'Route', key: 'url',
            render: r => r.url,
            externalLink: r => `https://${r.url}`,
            copyValue: r => `https://${r.url}`,
          },
          { header: 'Other', key: 'other', render: () => 'x' },
        ],
        getRowKey: r => r.url,
      });
      get config(): SignalListConfig<{ url: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ url: string }>) { this.configState.set(value); }
    }

    function copyButtons(fixture: { nativeElement: HTMLElement }): HTMLButtonElement[] {
      return Array.from(fixture.nativeElement.querySelectorAll('app-copy-to-clipboard button'));
    }

    it('links the card title when its column has externalLink', async () => {
      const fixture = TestBed.createComponent(RouteHost);
      fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
      await fixture.whenStable();
      const anchor = fixture.nativeElement.querySelector('a[href="https://app.example.com/p"]') as HTMLAnchorElement | null;
      expect(anchor).not.toBeNull();
      expect(anchor!.getAttribute('target')).toBe('_blank');
      expect(anchor!.textContent).toContain('app.example.com/p');
    });

    it('puts a copy button beside a copyValue column in card view', async () => {
      const fixture = TestBed.createComponent(RouteHost);
      fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
      await fixture.whenStable();
      expect(copyButtons(fixture).length).toBe(1);
      expect(copyButtons(fixture)[0].getAttribute('aria-label')).toBe('Copy https://app.example.com/p');
    });

    // The unit tests see no layout, so this checks the class that carries it:
    // a value that wraps must not leave the button on the line above a link.
    it('keeps a card field\'s copy button in one row with its value', async () => {
      const fixture = TestBed.createComponent(RouteHost);
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        viewMode: signal<'table' | 'card'>('card'),
        columns: [
          { header: 'Name', key: 'name', render: () => 'n' },
          { header: 'Route', key: 'url', render: r => r.url, copyValue: r => r.url },
          { header: 'Other', key: 'other', render: () => 'x' },
        ],
      };
      await fixture.whenStable();
      const holder = copyButtons(fixture)[0].closest('[data-test="copy-value"]')!.parentElement!;
      const other = fixture.nativeElement.querySelector('span[title="x"]') as HTMLElement;
      expect(holder.classList).toContain('flex');
      expect(other.classList).not.toContain('flex');
    });

    // Checks the class for the layout, as above: by its icon, the link would stand higher than the copy button.
    it('lets the text of a table cell\'s external link set its line, not the icon', async () => {
      const fixture = TestBed.createComponent(RouteHost);
      await fixture.whenStable();
      const link = fixture.nativeElement.querySelector('td a[href="https://app.example.com/p"]') as HTMLAnchorElement;
      expect(link.querySelector('.self-baseline')!.textContent).toBe('app.example.com/p');
    });

    it('puts a copy button beside a copyValue column in table view', async () => {
      const fixture = TestBed.createComponent(RouteHost);
      await fixture.whenStable();
      expect(copyButtons(fixture).length).toBe(1);
      expect(copyButtons(fixture)[0].getAttribute('aria-label')).toBe('Copy https://app.example.com/p');
    });
  });

  // A column with `open` renders its text as a button that calls it with
  // the row: the Kubernetes lists open a resource preview this way.
  describe('open column (open)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`,
    })
    class OpenHost {
      opened: string[] = [];
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: signal([{ name: 'pod-a' }]).asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: signal(0),
        pageSize: signal(10),
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', key: 'name', render: r => r.name, open: r => { this.opened.push(r.name); } },
          { header: 'Other', key: 'other', render: () => 'x' },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    function openButton(fixture: { nativeElement: HTMLElement }): HTMLButtonElement | null {
      return fixture.nativeElement.querySelector('button[data-test="cell-open"]');
    }

    it('renders the cell as a button that opens the row in table view', async () => {
      const fixture = TestBed.createComponent(OpenHost);
      await fixture.whenStable();
      const button = openButton(fixture);
      expect(button).not.toBeNull();
      expect(button!.getAttribute('type')).toBe('button');
      expect(button!.textContent!.trim()).toBe('pod-a');
      button!.click();
      expect(fixture.componentInstance.opened).toEqual(['pod-a']);
    });

    it('renders the card title as a button that opens the row in card view', async () => {
      const fixture = TestBed.createComponent(OpenHost);
      fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
      await fixture.whenStable();
      const button = openButton(fixture);
      expect(button).not.toBeNull();
      expect(button!.textContent!.trim()).toBe('pod-a');
      button!.click();
      expect(fixture.componentInstance.opened).toEqual(['pod-a']);
    });
  });

  // A pill holds a short state; its column's tooltip can say more on hover
  // (the service-instance lists put a failed operation's reason there).
  describe('pill column hover text (tooltip)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`,
    })
    class PillHost {
      items = signal([{ name: 'db', state: 'Update failed', reason: 'quota exceeded' }]);
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string; state: string; reason: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(1).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: signal(0),
        pageSize: signal(10),
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Name', key: 'name', render: r => r.name },
          { header: 'State', key: 'state', kind: 'pill', render: r => r.state, tooltip: r => `${r.state} — ${r.reason}` },
          { header: 'Plain', key: 'plain', kind: 'pill', render: r => r.state },
        ],
        getRowKey: r => r.name,
      });
      get config(): SignalListConfig<{ name: string; state: string; reason: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string; state: string; reason: string }>) { this.configState.set(value); }
    }

    // The title sits on the pill's cell (table) or value span (card).
    const pillTitles = (fixture: { nativeElement: HTMLElement }) =>
      Array.from(fixture.nativeElement.querySelectorAll('span.rounded'))
        .map(pill => pill.parentElement!.getAttribute('title'));

    for (const viewMode of ['table', 'card'] as const) {
      it(`titles a pill with its tooltip, else its text (${viewMode})`, async () => {
        const fixture = TestBed.createComponent(PillHost);
        fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal(viewMode) };
        await fixture.whenStable();
        expect(pillTitles(fixture)).toEqual(['Update failed — quota exceeded', 'Update failed']);
      });
    }
  });

  describe('bulk-action bar (bulkActions slot)', () => {
    @Component({
      standalone: true,
      imports: [SignalListComponent],
      template: `<app-signal-list [config]="config" />`
    })
    class BulkHost {
      items = signal([{ name: 'one' }, { name: 'two' }, { name: 'three' }]);
      selected = signal<ReadonlySet<string>>(new Set<string>());
      pageIndex = signal(0);
      pageSize = signal(10);
      runSpy = vi.fn();
      // Signal-backed so a test that swaps the config after the first
      // render schedules change detection (zoneless, like the app).
      readonly configState = signal<SignalListConfig<{ name: string }>>({
        pagedItems: this.items.asReadonly(),
        totalFilteredResults: signal(3).asReadonly(),
        totalPages: signal(1).asReadonly(),
        pageIndex: this.pageIndex,
        pageSize: this.pageSize,
        isAnyLoading: signal(false).asReadonly(),
        errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
        columns: [
          { header: 'Pick', key: 'pick', kind: 'checkbox', render: () => '',
            checkbox: { selectedKeys: this.selected } },
          { header: 'Name', render: r => r.name },
        ],
        getRowKey: r => r.name,
        bulkActions: [
          { label: 'Delete', icon: 'delete', danger: true, run: this.runSpy },
        ],
      });
      get config(): SignalListConfig<{ name: string }> { return this.configState(); }
      set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
    }

    it('does not render the bar when selection is empty', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).toBeNull();
    });

    it('renders the bar with count and action when 1+ rows are selected', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      fixture.componentInstance.selected.set(new Set(['one', 'two']));
      await fixture.whenStable();
      const bar = fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]');
      expect(bar).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[data-test="bulk-selected-count"]').textContent).toContain('2 selected');
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-Delete"]')).not.toBeNull();
    });

    it('clicking a bulk action invokes run with the selection snapshot', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      fixture.componentInstance.selected.set(new Set(['one', 'three']));
      await fixture.whenStable();
      const btn = fixture.nativeElement.querySelector('[data-test="bulk-action-Delete"]') as HTMLButtonElement;
      btn.click();
      await fixture.whenStable();
      expect(fixture.componentInstance.runSpy).toHaveBeenCalledTimes(1);
      const passed = fixture.componentInstance.runSpy.mock.calls[0][0] as ReadonlySet<string>;
      expect(passed.has('one')).toBe(true);
      expect(passed.has('three')).toBe(true);
      expect(passed.size).toBe(2);
    });

    it('Clear button empties the selection', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      fixture.componentInstance.selected.set(new Set(['one', 'two']));
      await fixture.whenStable();
      const clear = fixture.nativeElement.querySelector('[data-test="bulk-clear"]') as HTMLButtonElement;
      clear.click();
      await fixture.whenStable();
      expect(fixture.componentInstance.selected().size).toBe(0);
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).toBeNull();
    });

    it('bar stays hidden when bulkActions is undefined even with selection', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      fixture.componentInstance.config = { ...fixture.componentInstance.config, bulkActions: undefined };
      fixture.componentInstance.selected.set(new Set(['one']));
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).toBeNull();
    });

    it('bar stays hidden when bulkActions is empty array', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      fixture.componentInstance.config = { ...fixture.componentInstance.config, bulkActions: [] };
      fixture.componentInstance.selected.set(new Set(['one']));
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).toBeNull();
    });

    it('disabled action does not invoke run', async () => {
      const fixture = TestBed.createComponent(BulkHost);
      const spy = vi.fn();
      fixture.componentInstance.config = {
        ...fixture.componentInstance.config,
        bulkActions: [{ label: 'Delete', run: spy, disabled: signal(true).asReadonly() }],
      };
      fixture.componentInstance.selected.set(new Set(['one']));
      await fixture.whenStable();
      const btn = fixture.nativeElement.querySelector('[data-test="bulk-action-Delete"]') as HTMLButtonElement;
      expect(isOff(btn)).toBe(true);
      btn.click();
      await fixture.whenStable();
      expect(spy).not.toHaveBeenCalled();
    });
  });
});

@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config" />`
})
class RowStateHost {
  items = signal([{ name: 'one' }, { name: 'two' }]);
  states: Record<string, ReturnType<typeof signal<SignalListRowState>>> = {
    one: signal<SignalListRowState>({ warning: true, message: 'name taken' }),
    two: signal<SignalListRowState>({}),
  };
  // Signal-backed so a test that swaps the config after the first
  // render schedules change detection (zoneless, like the app).
  readonly configState = signal<SignalListConfig<{ name: string }>>({
    pagedItems: this.items.asReadonly(),
    totalFilteredResults: signal(2).asReadonly(),
    totalPages: signal(1).asReadonly(),
    pageIndex: signal(0),
    pageSize: signal(10),
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
    columns: [{ header: 'Name', render: r => r.name }],
    getRowKey: r => r.name,
    rowState: r => this.states[r.name] ?? null,
  });
  get config(): SignalListConfig<{ name: string }> { return this.configState(); }
  set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
}

describe('SignalListComponent rowState', () => {
  it('renders a message sub-row only for rows with a message', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    await fixture.whenStable();
    const msgs = fixture.nativeElement.querySelectorAll('[data-test="row-message"]');
    expect(msgs.length).toBe(1);
    expect(msgs[0].textContent).toContain('name taken');
  });

  it('tints the message strip (not the data row) and uses the warning icon for warning state', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    await fixture.whenStable();
    const rows = fixture.nativeElement.querySelectorAll('[data-test="row"]');
    expect(rows[0].className).not.toContain('border-warning-300');
    const msg = fixture.nativeElement.querySelector('[data-test="row-message"]');
    expect(msg.className).toContain('border-warning-300');
    const icon = msg.querySelector('.material-icons');
    expect(icon.textContent).toContain('warning');
  });

  it('uses the info icon for info state and red tint on the error message strip', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    fixture.componentInstance.states['one'].set({ info: true, message: 'just connecting' });
    fixture.componentInstance.states['two'].set({ error: true, message: 'bad' });
    await fixture.whenStable();
    const rows = fixture.nativeElement.querySelectorAll('[data-test="row"]');
    expect(rows[1].className).not.toContain('border-danger-300');
    const msgs = fixture.nativeElement.querySelectorAll('[data-test="row-message"]');
    expect(msgs[1].className).toContain('border-danger-300');
    const icons = fixture.nativeElement.querySelectorAll('[data-test="row-message"] .material-icons');
    expect(icons[0].textContent).toContain('info');
    expect(icons[1].textContent).toContain('warning'); // error → warning glyph
  });

  it('re-renders a row when its state signal changes (no pagedItems identity change)', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('[data-test="row-message"]').length).toBe(1);
    fixture.componentInstance.states['two'].set({ error: true, message: 'now invalid' });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('[data-test="row-message"]').length).toBe(2);
    expect(fixture.nativeElement.textContent).toContain('now invalid');
  });

  it('renders structured segments: bold, line break, and link', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    fixture.componentInstance.states['one'].set({
      error: true,
      message: [
        { text: 'Conflict', bold: true },
        { text: 'see docs', break: true, link: ['/help'] },
      ],
    });
    await fixture.whenStable();
    const msg = fixture.nativeElement.querySelector('[data-test="row-message"]');
    expect(msg.querySelector('.font-semibold')?.textContent).toContain('Conflict');
    expect(msg.querySelector('br')).not.toBeNull();
    const link = msg.querySelector('a');
    expect(link).not.toBeNull();
    expect(link.textContent).toContain('see docs');
  });

  it('renders no message rows and no tint when rowState returns null', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    fixture.componentInstance.config = { ...fixture.componentInstance.config, rowState: () => null };
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('[data-test="row-message"]').length).toBe(0);
    const rows = fixture.nativeElement.querySelectorAll('[data-test="row"]');
    expect(rows[0].className).not.toContain('border-warning-300');
  });
});

@Component({
  standalone: true,
  imports: [SignalListComponent, SignalListCellTemplateDirective],
  template: `
    <app-signal-list [config]="config">
      <ng-template appSignalListCell="__rowMessage" let-row>
        <span data-test="custom-msg">custom for {{ row.name }}</span>
      </ng-template>
    </app-signal-list>`
})
class RowMessageTemplateHost {
  items = signal([{ name: 'one' }]);
  // Signal-backed so a test that swaps the config after the first
  // render schedules change detection (zoneless, like the app).
  readonly configState = signal<SignalListConfig<{ name: string }>>({
    pagedItems: this.items.asReadonly(),
    totalFilteredResults: signal(1).asReadonly(),
    totalPages: signal(1).asReadonly(),
    pageIndex: signal(0),
    pageSize: signal(10),
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
    columns: [{ header: 'Name', render: r => r.name }],
    getRowKey: r => r.name,
    rowState: () => signal<SignalListRowState>({ warning: true, message: 'plain that should be overridden' }).asReadonly(),
  });
  get config(): SignalListConfig<{ name: string }> { return this.configState(); }
  set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
}

describe('SignalListComponent rowState __rowMessage template', () => {
  it('projects the custom message template instead of the declarative message', async () => {
    const fixture = TestBed.createComponent(RowMessageTemplateHost);
    await fixture.whenStable();
    const msg = fixture.nativeElement.querySelector('[data-test="row-message"]');
    expect(msg).not.toBeNull();
    expect(msg.querySelector('[data-test="custom-msg"]')?.textContent).toContain('custom for one');
    expect(msg.textContent).not.toContain('plain that should be overridden');
  });
});

@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config" />`
})
class SelectAllHost {
  items = signal([{ name: 'one' }, { name: 'two' }, { name: 'three' }]);
  selected = signal<ReadonlySet<string>>(new Set());
  toggled = 0;
  // Signal-backed so a test that swaps the config after the first
  // render schedules change detection (zoneless, like the app).
  readonly configState = signal<SignalListConfig<{ name: string }>>({
    pagedItems: this.items.asReadonly(),
    totalFilteredResults: signal(3).asReadonly(),
    totalPages: signal(1).asReadonly(),
    pageIndex: signal(0),
    pageSize: signal(10),
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
    columns: [
      {
        header: '', key: 'sel', kind: 'checkbox', render: () => '',
        checkbox: {
          selectedKeys: this.selected,
          selectAll: {
            selectableCount: () => 3,
            onToggle: () => { this.toggled++; },
          },
        },
      },
      { header: 'Name', key: 'name', render: r => r.name },
    ],
    getRowKey: r => r.name,
  });
  get config(): SignalListConfig<{ name: string }> { return this.configState(); }
  set config(value: SignalListConfig<{ name: string }>) { this.configState.set(value); }
}

describe('SignalListComponent checkbox select-all header', () => {
  it('renders a tri-state select-all header checkbox for a checkbox column with selectAll', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="select-all"]')).not.toBeNull();
  });

  it('is unchecked + not indeterminate when nothing is selected', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    await fixture.whenStable();
    const cb = fixture.nativeElement.querySelector('[data-test="select-all"]') as HTMLInputElement;
    expect(cb.checked).toBe(false);
    expect(cb.indeterminate).toBe(false);
  });

  it('is indeterminate when some but not all rows are selected', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    fixture.componentInstance.selected.set(new Set(['one']));
    await fixture.whenStable();
    const cb = fixture.nativeElement.querySelector('[data-test="select-all"]') as HTMLInputElement;
    expect(cb.checked).toBe(false);
    expect(cb.indeterminate).toBe(true);
  });

  it('is checked when all selectable rows are selected', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    fixture.componentInstance.selected.set(new Set(['one', 'two', 'three']));
    await fixture.whenStable();
    const cb = fixture.nativeElement.querySelector('[data-test="select-all"]') as HTMLInputElement;
    expect(cb.checked).toBe(true);
    expect(cb.indeterminate).toBe(false);
  });

  it('invokes onToggle when the header checkbox is clicked', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    await fixture.whenStable();
    const cb = fixture.nativeElement.querySelector('[data-test="select-all"]') as HTMLInputElement;
    cb.click();
    expect(fixture.componentInstance.toggled).toBe(1);
  });

  it('renders no select-all header when the checkbox binding omits selectAll', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { header: '', key: 'sel', kind: 'checkbox', render: () => '', checkbox: { selectedKeys: fixture.componentInstance.selected } },
        { header: 'Name', key: 'name', render: r => r.name },
      ],
    };
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="select-all"]')).toBeNull();
  });
});

describe('SignalListComponent rowState blocked/deleting/busy (multiline-ops feedback)', () => {
  it('renders a "Deleting" bar and dims/locks the row when deleting', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    fixture.componentInstance.states['one'].set({ deleting: true });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="row-deleting"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="row-deleting"]').textContent).toContain('Deleting');
    const rows = fixture.nativeElement.querySelectorAll('[data-test="row"]');
    expect(rows[0].className).toContain('pointer-events-none');
  });

  it('dims and locks a blocked row', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    fixture.componentInstance.states['two'].set({ blocked: true });
    await fixture.whenStable();
    const rows = fixture.nativeElement.querySelectorAll('[data-test="row"]');
    expect(rows[1].className).toContain('opacity-60');
    expect(rows[1].className).toContain('pointer-events-none');
  });

  it('renders a busy spinner row when busy', async () => {
    const fixture = TestBed.createComponent(RowStateHost);
    fixture.componentInstance.states['one'].set({ busy: true, message: 'working' });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="row-busy"]')).not.toBeNull();
  });
});

// Checklist-popup filter input (config.filterMultis / SignalListMultiFilter).
// Stack is the first consumer of this control; status is the second
// filterMultis entry on the same field-selector, elsewhere.
@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config" />`
})
class MultiFilterHost {
  items = signal([
    { name: 'one', stack: 'cflinuxfs4' },
    { name: 'two', stack: 'cflinuxfs5' },
  ]);
  pageIndex = signal(0);
  pageSize = signal(10);
  filterField = signal('stackName');
  selectedStacks = signal<string[] | null>(null);
  stackOptions = signal(['cflinuxfs4', 'cflinuxfs5', 'windows']);
  // Signal-backed so a test that swaps the config after the first
  // render schedules change detection (zoneless, like the app).
  readonly configState = signal<SignalListConfig<{ name: string; stack: string }>>({
    pagedItems: this.items.asReadonly(),
    totalFilteredResults: signal(2).asReadonly(),
    totalPages: signal(1).asReadonly(),
    pageIndex: this.pageIndex,
    pageSize: this.pageSize,
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
    columns: [
      { header: 'Name', key: 'name', render: r => r.name },
      { header: 'Stack', key: 'stackName', render: r => r.stack },
    ],
    getRowKey: r => r.name,
    nameFilter: signal(''),
    filterColumns: ['name', 'stackName'],
    filterField: this.filterField,
    filterMultis: [{
      field: 'stackName',
      options: this.stackOptions.asReadonly(),
      selected: this.selectedStacks,
    }],
  });
  get config(): SignalListConfig<{ name: string; stack: string }> { return this.configState(); }
  set config(value: SignalListConfig<{ name: string; stack: string }>) { this.configState.set(value); }
}

describe('SignalListComponent checklist-popup filter (filterMultis)', () => {
  function componentWith(fixture: ReturnType<typeof TestBed.createComponent<MultiFilterHost>>) {
    return fixture.debugElement.children[0].componentInstance as SignalListComponent<{ name: string; stack: string }>;
  }

  it('renders the checklist toggle instead of the text input when filterField matches a filterMultis entry', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="name-filter"]')).toBeNull();
  });

  it('says to use "/" between parts when the filtered column is shown as parts', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    const config = fixture.componentInstance.config;
    fixture.componentInstance.config = {
      ...config,
      columns: [...config.columns, { header: 'CF/Org/Space', key: 'cfOrgSpace', render: () => '' }],
      filterColumns: ['name', 'stackName', 'cfOrgSpace'],
    };
    fixture.componentInstance.filterField.set('cfOrgSpace');
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('[data-test="name-filter"]') as HTMLInputElement;
    expect(input.placeholder).toBe('Filter by CF/Org/Space (use / between parts)');
    fixture.componentInstance.filterField.set('name');
    await fixture.whenStable();
    expect(input.placeholder).toBe('Filter by Name');
  });

  it('falls back to the text input when filterField does not match any filterMultis entry', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    fixture.componentInstance.filterField.set('name');
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-test="name-filter"]')).not.toBeNull();
  });

  describe('multiSummary() — the four button-label states', () => {
    it('reads "All (n)" when selected is null (the default)', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      expect(component.multiSummary(component.activeMulti()!)).toBe('All (3)');
    });

    it('reads "All (n)" when every option is explicitly selected', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set(['cflinuxfs4', 'cflinuxfs5', 'windows']);
      await fixture.whenStable();
      const component = componentWith(fixture);
      expect(component.multiSummary(component.activeMulti()!)).toBe('All (3)');
    });

    it('reads the bare value when exactly one option is selected', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set(['cflinuxfs4']);
      await fixture.whenStable();
      const component = componentWith(fixture);
      expect(component.multiSummary(component.activeMulti()!)).toBe('cflinuxfs4');
    });

    it('reads "x of y selected" for a partial pick', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set(['cflinuxfs4', 'windows']);
      await fixture.whenStable();
      const component = componentWith(fixture);
      expect(component.multiSummary(component.activeMulti()!)).toBe('2 of 3 selected');
    });

    it('reads "None — showing all" when the selection is explicitly emptied', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set([]);
      await fixture.whenStable();
      const component = componentWith(fixture);
      expect(component.multiSummary(component.activeMulti()!)).toBe('None — showing all');
    });
  });

  describe('toggleMultiOption() set math', () => {
    it('starting from null (all), unchecking one option produces the explicit remaining set', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.toggleMultiOption(component.activeMulti()!, 'windows');
      expect(fixture.componentInstance.selectedStacks()).toEqual(['cflinuxfs4', 'cflinuxfs5']);
    });

    it('checking every option back on collapses the selection to null, not an explicit full list', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set(['cflinuxfs4', 'cflinuxfs5']);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.toggleMultiOption(component.activeMulti()!, 'windows');
      expect(fixture.componentInstance.selectedStacks()).toBe(null);
    });

    it('unchecking the last remaining option leaves an explicit empty array, not null', async () => {
      // Distinguishing [] from null is what lets the popup show the
      // "showing all" note instead of silently reverting to "all".
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set(['cflinuxfs4']);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.toggleMultiOption(component.activeMulti()!, 'cflinuxfs4');
      expect(fixture.componentInstance.selectedStacks()).toEqual([]);
    });

    it('resets pageIndex to 0', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.pageIndex.set(3);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.toggleMultiOption(component.activeMulti()!, 'windows');
      expect(fixture.componentInstance.pageIndex()).toBe(0);
    });
  });

  it('shows the "Nothing selected — showing all" note in the popup when the selection is explicitly empty', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    fixture.componentInstance.selectedStacks.set([]);
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Nothing selected — showing all');
  });

  it('toggling a checkbox in the popup updates the selection', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    const boxes = fixture.nativeElement.querySelectorAll('input[type="checkbox"]') as NodeListOf<HTMLInputElement>;
    boxes[0].click();
    await fixture.whenStable();
    expect(fixture.componentInstance.selectedStacks()).toEqual(['cflinuxfs5', 'windows']);
  });

  it('closes the popup on the Close button and on any click outside the control', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    (fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(component.multiPopupOpen()).toBe(true);

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await fixture.whenStable();
    expect(component.multiPopupOpen()).toBe(false);
  });

  it('Escape closes the popup — the same affordance the text input it replaces offers', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    const wrap = fixture.nativeElement.querySelector('[data-test="multi-filter-wrap"]') as HTMLElement;
    (wrap.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(component.multiPopupOpen()).toBe(true);

    wrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(component.multiPopupOpen()).toBe(false);
  });

  it('changing filterField closes an open popup', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    (fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(component.multiPopupOpen()).toBe(true);
    component.onFilterFieldChange('name');
    expect(component.multiPopupOpen()).toBe(false);
  });

  describe('popup Clear button', () => {
    async function openPopup(fixture: ReturnType<typeof TestBed.createComponent<MultiFilterHost>>): Promise<HTMLButtonElement> {
      (fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
      await fixture.whenStable();
      return fixture.nativeElement.querySelector('[data-test="multi-filter-clear"]') as HTMLButtonElement;
    }

    it('is disabled while the filter is already inactive (null selection)', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      await fixture.whenStable();
      expect(isOff((await openPopup(fixture)))).toBe(true);
    });

    it('resets the selection to null, pages back to 0, and leaves the popup open', async () => {
      const fixture = TestBed.createComponent(MultiFilterHost);
      fixture.componentInstance.selectedStacks.set(['cflinuxfs4']);
      fixture.componentInstance.pageIndex.set(3);
      await fixture.whenStable();
      const clear = await openPopup(fixture);
      expect(isOn(clear)).toBe(true);

      clear.click();
      await fixture.whenStable();

      expect(fixture.componentInstance.selectedStacks()).toBe(null);
      expect(fixture.componentInstance.pageIndex()).toBe(0);
      const component = componentWith(fixture);
      expect(component.multiPopupOpen()).toBe(true);
      // Visible feedback: the popup stays up while the toggle summary and
      // the button's own disabled state flip to the neutral form
      expect(fixture.nativeElement.querySelector('[data-test="multi-filter-clear"]')).not.toBeNull();
      expect(isOff((fixture.nativeElement.querySelector('[data-test="multi-filter-clear"]') as HTMLButtonElement))).toBe(true);
      expect(component.multiSummary(component.activeMulti()!)).toBe('All (3)');
    });
  });
});

// Range-comparison filter input (config.filterRanges / SignalListRangeFilter).
// Mirrors the checklist-popup fixture above; lastRefreshedAt is the first
// consumer of this control.
@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config" />`
})
class RangeFilterHost {
  items = signal([
    { name: 'one', lastRefreshedAt: '2026-05-01' },
    { name: 'two', lastRefreshedAt: '2026-06-01' },
  ]);
  pageIndex = signal(0);
  pageSize = signal(10);
  filterField = signal('lastRefreshedAt');
  selectedRange = signal<SignalListRangeValue | null>(null);
  // Signal-backed so a test that swaps the config after the first
  // render schedules change detection (zoneless, like the app).
  readonly configState = signal<SignalListConfig<{ name: string; lastRefreshedAt: string }>>({
    pagedItems: this.items.asReadonly(),
    totalFilteredResults: signal(2).asReadonly(),
    totalPages: signal(1).asReadonly(),
    pageIndex: this.pageIndex,
    pageSize: this.pageSize,
    isAnyLoading: signal(false).asReadonly(),
    errorsByCnsi: signal(new Map<string, unknown>()).asReadonly(),
    columns: [
      { header: 'Name', key: 'name', render: r => r.name },
      { header: 'Last Refreshed', key: 'lastRefreshedAt', render: r => r.lastRefreshedAt },
    ],
    getRowKey: r => r.name,
    nameFilter: signal(''),
    filterColumns: ['name', 'lastRefreshedAt'],
    filterField: this.filterField,
    filterRanges: [{
      field: 'lastRefreshedAt',
      valueType: 'date',
      selected: this.selectedRange,
    }],
  });
  get config(): SignalListConfig<{ name: string; lastRefreshedAt: string }> { return this.configState(); }
  set config(value: SignalListConfig<{ name: string; lastRefreshedAt: string }>) { this.configState.set(value); }
}

describe('SignalListComponent range filter (filterRanges)', () => {
  function componentWith(fixture: ReturnType<typeof TestBed.createComponent<RangeFilterHost>>) {
    return fixture.debugElement.children[0].componentInstance as SignalListComponent<{ name: string; lastRefreshedAt: string }>;
  }

  it('activeRange resolves when filterField names a range field, activeMulti stays undefined', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    expect(component.activeRange()?.field).toBe('lastRefreshedAt');
    expect(component.activeMulti()).toBeUndefined();
  });

  it('updateRange collapses an empty primary bound to null (no constraint)', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    const fr = component.activeRange()!;
    component.updateRange(fr, { op: 'gte', a: '2026-05-01' });
    expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'gte', a: '2026-05-01' });
    component.updateRange(fr, { a: '' });
    expect(fixture.componentInstance.selectedRange()).toBe(null);
  });

  it('updateRange resets to page 0', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    fixture.componentInstance.pageIndex.set(3);
    await fixture.whenStable();
    const component = componentWith(fixture);
    component.updateRange(component.activeRange()!, { op: 'gte', a: '2026-05-01' });
    expect(fixture.componentInstance.pageIndex()).toBe(0);
  });

  it('hasActiveFilter sees a non-null range selection and Clear resets it', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    fixture.componentInstance.selectedRange.set({ op: 'lt', a: '2026-01-01' });
    expect(component.hasActiveFilter()).toBe(true);
    fixture.componentInstance.selectedRange.set(null);
    expect(component.hasActiveFilter()).toBe(false);
  });

  it('rangeSummary renders Any / single-bound / between forms', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    await fixture.whenStable();
    const component = componentWith(fixture);
    const fr = component.activeRange()!;
    expect(component.rangeSummary(fr)).toBe('Any');

    fixture.componentInstance.selectedRange.set({ op: 'gte', a: '2026-05-01' });
    expect(component.rangeSummary(fr)).toBe('≥ 2026-05-01');

    fixture.componentInstance.selectedRange.set({ op: 'between', a: '2026-05-01', b: '2026-06-01' });
    expect(component.rangeSummary(fr)).toBe('2026-05-01 – 2026-06-01');
  });

  // Reproduces the real UI sequence: the "between" <select> and the two
  // <input> bounds each fire their own (change) event, so op and a/b land
  // in SEPARATE updateRange() calls — never merged in one patch like the
  // collapse test above. An op-only patch must survive so the template's
  // between-branch gate (`selected()?.op === 'between'`) can ever see the
  // op and render the second input + inclusive checkboxes.
  describe('updateRange sequence: pick "between" before typing any bound', () => {
    it('(a) op-only patch to "between" with empty bounds stores a non-null selection with op "between"', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { op: 'between' });
      expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'between', a: '' });
      expect(component.hasActiveFilter()).toBe(false);
    });

    it('(b) then typing the first bound keeps op "between" (not reset to gte)', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { op: 'between' });
      component.updateRange(fr, { a: '2026-05-01' });
      expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'between', a: '2026-05-01' });
      expect(component.hasActiveFilter()).toBe(false);
    });

    it('(c) then typing the second bound completes the range and activates the filter', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { op: 'between' });
      component.updateRange(fr, { a: '2026-05-01' });
      component.updateRange(fr, { b: '2026-06-01' });
      expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'between', a: '2026-05-01', b: '2026-06-01' });
      expect(component.hasActiveFilter()).toBe(true);
    });

    it('(d) clearing both bounds one at a time collapses back to null', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { op: 'between' });
      component.updateRange(fr, { a: '2026-05-01' });
      component.updateRange(fr, { b: '2026-06-01' });
      component.updateRange(fr, { a: '' });
      expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'between', a: '', b: '2026-06-01' });
      component.updateRange(fr, { b: '' });
      expect(fixture.componentInstance.selectedRange()).toBe(null);
    });
  });

  // Relative bound modes ("older than N days / business days"): the mode
  // select, count input, working-day toggles, and holiday count each fire
  // their own change event — same separate-events discipline as the
  // between sequence above.
  describe('relative bound modes', () => {
    it('a mode-only patch stores the mode without collapsing to null', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.updateRange(component.activeRange()!, { mode: 'days' });
      expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'gte', a: '', mode: 'days' });
      expect(component.hasActiveFilter()).toBe(false);
    });

    it('switching mode clears the bounds but keeps the op — a date is not a count', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { op: 'lt' });
      component.updateRange(fr, { a: '2026-05-01' });
      component.updateRange(fr, { mode: 'days' });
      expect(fixture.componentInstance.selectedRange()).toEqual({ op: 'lt', a: '', mode: 'days' });
    });

    it('switching to businessDays seeds a Mon–Fri working week', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      component.updateRange(component.activeRange()!, { mode: 'businessDays' });
      expect(fixture.componentInstance.selectedRange()?.workingDays).toEqual([1, 2, 3, 4, 5]);
    });

    it('toggleWorkingDay flips membership in both directions', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { mode: 'businessDays' });
      component.toggleWorkingDay(fr, 5); // Friday off
      expect(fixture.componentInstance.selectedRange()?.workingDays).toEqual([1, 2, 3, 4]);
      component.toggleWorkingDay(fr, 0); // Sunday on
      expect(fixture.componentInstance.selectedRange()?.workingDays).toEqual([1, 2, 3, 4, 0]);
    });

    it('full event sequence: mode, then count, then toggles, then holidays', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { op: 'lt' });
      component.updateRange(fr, { mode: 'businessDays' });
      expect(component.hasActiveFilter()).toBe(false); // no count yet
      component.updateRange(fr, { a: '30' });
      expect(component.hasActiveFilter()).toBe(true);
      component.toggleWorkingDay(fr, 5);
      component.updateRange(fr, { holidayCount: 2 });
      expect(fixture.componentInstance.selectedRange()).toEqual({
        op: 'lt', a: '30', mode: 'businessDays', workingDays: [1, 2, 3, 4], holidayCount: 2,
      });
      expect(component.hasActiveFilter()).toBe(true);
    });

    it('the last working day cannot be toggled off — a 7-day weekend is refused', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { mode: 'businessDays' });
      component.updateRange(fr, { a: '30' });
      for (const day of [1, 2, 3, 4]) component.toggleWorkingDay(fr, day);
      expect(fixture.componentInstance.selectedRange()?.workingDays).toEqual([5]);
      component.toggleWorkingDay(fr, 5); // refused: would empty the working week
      expect(fixture.componentInstance.selectedRange()?.workingDays).toEqual([5]);
      expect(component.hasActiveFilter()).toBe(true);
    });

    it('clearing the count in a relative range keeps mode, week, and holidays', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { mode: 'businessDays' });
      component.updateRange(fr, { a: '30' });
      component.toggleWorkingDay(fr, 5);
      component.updateRange(fr, { holidayCount: 2 });
      component.updateRange(fr, { a: '' }); // clear to retype
      expect(fixture.componentInstance.selectedRange()).toEqual({
        op: 'gte', a: '', mode: 'businessDays', workingDays: [1, 2, 3, 4], holidayCount: 2,
      });
      expect(component.hasActiveFilter()).toBe(false); // inert, but config survives
    });

    it('holidayCount patches are floored to non-negative integers', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      component.updateRange(fr, { mode: 'businessDays' });
      component.updateRange(fr, { holidayCount: 1.5 });
      expect(fixture.componentInstance.selectedRange()?.holidayCount).toBe(1);
      component.updateRange(fr, { holidayCount: -2 });
      expect(fixture.componentInstance.selectedRange()?.holidayCount).toBe(0);
      component.updateRange(fr, { holidayCount: Number.NaN });
      expect(fixture.componentInstance.selectedRange()?.holidayCount).toBe(0);
    });

    it('rangeSummary renders relative forms', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;

      fixture.componentInstance.selectedRange.set({ op: 'lt', a: '90', mode: 'days' });
      expect(component.rangeSummary(fr)).toBe('older than 90 days');

      fixture.componentInstance.selectedRange.set({ op: 'gte', a: '30', mode: 'businessDays', workingDays: [1, 2, 3, 4, 5] });
      expect(component.rangeSummary(fr)).toBe('within 30 business days');

      fixture.componentInstance.selectedRange.set({ op: 'gt', a: '7', mode: 'days' });
      expect(component.rangeSummary(fr)).toBe('newer than 7 days');

      fixture.componentInstance.selectedRange.set({ op: 'between', a: '90', b: '30', mode: 'days' });
      expect(component.rangeSummary(fr)).toBe('90 – 30 days ago');
    });

    it('resolvedDayLabel names the resolved day for a complete relative bound, null otherwise', async () => {
      // Frozen clock: the component and the expectation must see the same
      // "today", or a run straddling local midnight flakes. Only Date is
      // faked: whenStable() needs the real timers the scheduler runs on.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 7, 10, 12, 0)); // Mon 2026-08-10
      try {
        const fixture = TestBed.createComponent(RangeFilterHost);
        await fixture.whenStable();
        const component = componentWith(fixture);
        const fr = component.activeRange()!;

        fixture.componentInstance.selectedRange.set({ op: 'lt', a: '2026-05-01' });
        expect(component.resolvedDayLabel(fr, 'a')).toBeNull();

        fixture.componentInstance.selectedRange.set({ op: 'lt', a: '1', mode: 'days' });
        const expected = new Date(2026, 7, 9)
          .toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
        expect(component.resolvedDayLabel(fr, 'a')).toBe(expected);

        fixture.componentInstance.selectedRange.set({ op: 'lt', a: '', mode: 'days' });
        expect(component.resolvedDayLabel(fr, 'a')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('holiday warning is singular for one bound, plural with per-bound remedies for between', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      (fixture.nativeElement.querySelector('[data-test="range-filter-toggle"]') as HTMLButtonElement).click();
      await fixture.whenStable();
      const fr = component.activeRange()!;
      component.updateRange(fr, { mode: 'businessDays' });
      await fixture.whenStable();
      const warnText = () =>
        (fixture.nativeElement.querySelector('[data-test="range-holiday-warning"]') as HTMLElement).textContent!.replace(/\s+/g, ' ').trim();
      expect(warnText()).toContain('the resolved date');
      expect(warnText()).not.toContain('either');

      component.updateRange(fr, { op: 'between' });
      await fixture.whenStable();
      expect(warnText()).toContain('either resolved date');
      expect(warnText()).toContain('holiday count shifts both dates');
    });

    it('opLabel wording follows the mode', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      const component = componentWith(fixture);
      const fr = component.activeRange()!;
      expect(component.opLabel(fr, 'lt')).toBe('before');
      fixture.componentInstance.selectedRange.set({ op: 'lt', a: '90', mode: 'days' });
      expect(component.opLabel(fr, 'lt')).toBe('older than');
      expect(component.opLabel(fr, 'gte')).toBe('within');
    });
  });

  describe('popup Clear button', () => {
    async function openPopup(fixture: ReturnType<typeof TestBed.createComponent<RangeFilterHost>>): Promise<HTMLButtonElement> {
      (fixture.nativeElement.querySelector('[data-test="range-filter-toggle"]') as HTMLButtonElement).click();
      await fixture.whenStable();
      return fixture.nativeElement.querySelector('[data-test="range-filter-clear"]') as HTMLButtonElement;
    }

    it('is disabled while the filter is already inactive (null selection)', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      await fixture.whenStable();
      expect(isOff((await openPopup(fixture)))).toBe(true);
    });

    it('discards a configured relative range, pages back to 0, and leaves the popup open reading Any', async () => {
      const fixture = TestBed.createComponent(RangeFilterHost);
      // A relative range with configuration beyond its bounds — exactly the
      // state updateRange's implicit collapse refuses to destroy; the
      // explicit Clear is allowed to.
      fixture.componentInstance.selectedRange.set({ op: 'lte', a: '5', mode: 'businessDays', workingDays: [1, 2, 3, 4], holidayCount: 2 });
      fixture.componentInstance.pageIndex.set(2);
      await fixture.whenStable();
      const clear = await openPopup(fixture);
      expect(isOn(clear)).toBe(true);

      clear.click();
      await fixture.whenStable();

      expect(fixture.componentInstance.selectedRange()).toBe(null);
      expect(fixture.componentInstance.pageIndex()).toBe(0);
      const component = componentWith(fixture);
      expect(component.multiPopupOpen()).toBe(true);
      expect(isOff((fixture.nativeElement.querySelector('[data-test="range-filter-clear"]') as HTMLButtonElement))).toBe(true);
      expect(component.rangeSummary(component.activeRange()!)).toBe('Any');
    });
  });
});

// Controls that show no text of their own take their names from what sits
// beside them: the row's title cell, the column being filtered, or the
// "Sort:" / "Items per page:" captions.
describe('SignalListComponent control names', () => {
  const name = (el: Element | null) => el?.getAttribute('aria-label');

  it('names the row checkboxes after their row and the select-all box', async () => {
    const fixture = TestBed.createComponent(SelectAllHost);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    expect(name(root.querySelector('[data-test="select-all"]'))).toBe('Select all');
    const boxes = Array.from(root.querySelectorAll('[data-test="row-checkbox"]'));
    expect(boxes.map(name)).toEqual(['Select one', 'Select two', 'Select three']);

    fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
    await fixture.whenStable();
    const cardBoxes = Array.from(root.querySelectorAll('[data-test="card-select-checkbox"]'));
    expect(cardBoxes.map(name)).toEqual(['Select one', 'Select two', 'Select three']);
  });

  it('names the row radios after their column and row', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { header: 'Name', render: r => r.name },
        { header: 'Pick', key: 'pick', kind: 'radio', render: () => '', radio: { selectedKey: signal<string | null>(null) } },
      ],
    };
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    expect(Array.from(root.querySelectorAll('[data-test="row-radio"]')).map(name)).toEqual(['Pick one', 'Pick two']);

    fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
    await fixture.whenStable();
    expect(Array.from(root.querySelectorAll('[data-test="row-radio"]')).map(name)).toEqual(['Pick one', 'Pick two']);
  });

  it('names the favorite and actions buttons after their row', async () => {
    const fixture = TestBed.createComponent(Host);
    const cols = (title: boolean): SignalListColumn<{ name: string }>[] => [
      ...(title ? [{ header: 'Name', render: (r: { name: string }) => r.name }] : []),
      { header: '', kind: 'favorite', render: () => '', favorite: { keys: signal(new Set(['two'])), toggle: () => {} } },
      { header: '', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => {} }] },
    ];
    fixture.componentInstance.config = { ...fixture.componentInstance.config, columns: cols(true) };
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const names = (sel: string) => Array.from(root.querySelectorAll(sel)).map(name);
    const expected = {
      stars: ['Add one to favorites', 'Remove two from favorites'],
      actions: ['Actions for one', 'Actions for two'],
    };
    expect(names('[data-test="favorite-star"]')).toEqual(expected.stars);
    expect(names('[data-test="row-actions"]')).toEqual(expected.actions);

    fixture.componentInstance.config = { ...fixture.componentInstance.config, viewMode: signal<'table' | 'card'>('card') };
    await fixture.whenStable();
    expect(names('[data-test="favorite-star"]')).toEqual(expected.stars);
    expect(names('[data-test="row-actions"]')).toEqual(expected.actions);

    // No title column: no name to add, so the plain names stay.
    fixture.componentInstance.config = { ...fixture.componentInstance.config, columns: cols(false) };
    await fixture.whenStable();
    expect(names('[data-test="favorite-star"]')).toEqual(['Add to favorites', 'Remove from favorites']);
    expect(names('[data-test="row-actions"]')).toEqual(['Row actions', 'Row actions']);
  });

  // A screen reader says which column sorts the table, and which way: the
  // sorted header has aria-sort, and only that one (WCAG 1.3.1).
  it('marks the sorted column header with aria-sort', async () => {
    const fixture = TestBed.createComponent(Host);
    const sort = signal<{ field: string; direction: 'asc' | 'desc' }>({ field: 'name', direction: 'asc' });
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { key: 'name', header: 'Name', sortField: 'name', render: r => r.name },
        { key: 'size', header: 'Size', sortField: r => r.name, render: r => r.name },
      ],
      sort,
    };
    await fixture.whenStable();
    const ths = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('thead th')).map(th => th.getAttribute('aria-sort'));
    expect(ths()).toEqual(['ascending', null]);
    ((fixture.nativeElement as HTMLElement).querySelector('thead th button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(ths()).toEqual(['descending', null]);
  });

  it('names the sort and items-per-page drop-downs after their captions', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      viewMode: signal<'table' | 'card'>('card'),
      columns: [{ header: 'Name', sortField: 'name', render: r => r.name }],
      sort: signal({ field: 'name', direction: 'asc' as const }),
    };
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    expect(name(root.querySelector('[data-test="sort-controls"] select'))).toBe('Sort');
    expect(name(root.querySelector('[data-test="page-size"]'))).toBe('Items per page');
  });

  it('names the range popup fields after the filtered column', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    (root.querySelector('[data-test="range-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(name(root.querySelector('[data-test="range-mode"]'))).toBe('Last Refreshed range type');
    expect(name(root.querySelector('[data-test="range-op"]'))).toBe('Last Refreshed comparison');
    expect(name(root.querySelector('[data-test="range-a"]'))).toBe('Last Refreshed value');

    fixture.componentInstance.selectedRange.set({ op: 'between', a: '2026-05-01', b: '2026-06-01' });
    await fixture.whenStable();
    expect(name(root.querySelector('[data-test="range-a"]'))).toBe('Last Refreshed start');
    expect(name(root.querySelector('[data-test="range-b"]'))).toBe('Last Refreshed end');
  });
});

// Material icon ligatures are text: left exposed, a glyph names an icon-only
// button ("first_page") or prefixes a menu item ("link Connect").
describe('SignalListComponent icon glyphs and accessible names', () => {
  const render = async (extra: Partial<SignalListConfig<{ name: string }>> = {}) => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      columns: [
        { header: 'Name', render: r => r.name },
        {
          header: '', kind: 'actions', render: () => '',
          actions: () => [{ label: 'Connect', icon: 'link', invoke: () => {} }],
        },
      ],
      ...extra,
    };
    await fixture.whenStable();
    return fixture;
  };

  it('names the icon-only refresh and paging buttons', async () => {
    const fixture = await render();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[data-test="refresh"]')!.getAttribute('aria-label')).toBe('Refresh');
    const labels = Array.from(el.querySelectorAll('button[title$=" page"]')).map(b => b.getAttribute('aria-label'));
    expect(labels).toEqual(['First page', 'Previous page', 'Next page', 'Last page']);
  });

  it('hides icon glyphs, so a menu item is named by its label alone', async () => {
    const fixture = await render();
    const el: HTMLElement = fixture.nativeElement;
    (el.querySelector('[data-test="row-actions"]') as HTMLButtonElement).click();
    await fixture.whenStable();

    const exposed = Array.from(el.querySelectorAll('.material-icons'))
      .filter(i => i.getAttribute('aria-hidden') !== 'true')
      .map(i => i.textContent!.trim());
    expect(exposed).toEqual([]);
  });

  it('hides the glyphs of card view and the empty state too', async () => {
    const card = await render({ viewMode: signal<'table' | 'card'>('card') });
    (card.nativeElement.querySelector('[data-test="row-actions"]') as HTMLButtonElement).click();
    await card.whenStable();
    const empty = await render({ pagedItems: signal([]).asReadonly(), totalFilteredResults: signal(0).asReadonly() });

    for (const el of [card.nativeElement, empty.nativeElement] as HTMLElement[]) {
      const exposed = Array.from(el.querySelectorAll('.material-icons'))
        .filter(i => i.getAttribute('aria-hidden') !== 'true')
        .map(i => i.textContent!.trim());
      expect(exposed).toEqual([]);
    }
  });
});

// WCAG 2.4.3: a control that turns itself off, or goes away, when pressed
// must not leave keyboard focus on the page body.
describe('SignalListComponent keeps focus on a pressed control', () => {
  const button = (root: HTMLElement, text: string) =>
    Array.from(root.querySelectorAll('button')).find(b => b.textContent!.trim() === text) as HTMLButtonElement;

  it('Refresh stays focusable while it works and ignores a second press', async () => {
    let resolveRefresh!: () => void;
    const onRefresh = vi.fn(() => new Promise<void>(r => { resolveRefresh = r; }));
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = { ...fixture.componentInstance.config, onRefresh };
    await fixture.whenStable();
    const refresh = fixture.nativeElement.querySelector('[data-test="refresh"]') as HTMLButtonElement;
    refresh.focus();

    refresh.click();
    await fixture.whenStable();
    expect(isOff(refresh)).toBe(true);
    expect(document.activeElement).toBe(refresh);
    refresh.click();
    expect(onRefresh).toHaveBeenCalledOnce();

    resolveRefresh();
    await fixture.whenStable();
    expect(isOn(refresh)).toBe(true);
  });

  it('Clear filters and sort ignores a press while no filter is set', async () => {
    const fixture = TestBed.createComponent(Host);
    const onClear = vi.fn();
    fixture.componentInstance.config = { ...fixture.componentInstance.config, nameFilter: signal(''), onClear };
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="clear-filters"]') as HTMLButtonElement).click();
    expect(onClear).not.toHaveBeenCalled();
  });

  it('the pager buttons at either end ignore a press', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.config = { ...fixture.componentInstance.config, totalPages: signal(2).asReadonly() };
    await fixture.whenStable();
    const pager = (title: string) => fixture.nativeElement.querySelector(`[title="${title}"]`) as HTMLButtonElement;

    // First and Last set the page they are already on, so only Previous and
    // Next show the press is ignored; all four must be off.
    expect(isOff(pager('First page'))).toBe(true);
    expect(isOff(pager('Previous page'))).toBe(true);
    pager('Previous page').click();
    await fixture.whenStable();
    expect(fixture.componentInstance.pageIndex()).toBe(0);

    fixture.componentInstance.pageIndex.set(1);
    await fixture.whenStable();
    expect(isOff(pager('Next page'))).toBe(true);
    expect(isOff(pager('Last page'))).toBe(true);
    pager('Next page').click();
    await fixture.whenStable();
    expect(fixture.componentInstance.pageIndex()).toBe(1);
  });

  it('the checklist popup Clear ignores a press while the filter is not set', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    fixture.componentInstance.pageIndex.set(3);
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="multi-filter-clear"]') as HTMLButtonElement).click();
    expect(fixture.componentInstance.pageIndex()).toBe(3);
  });

  it('the range popup Clear ignores a press while the filter is not set', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    fixture.componentInstance.pageIndex.set(3);
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="range-filter-toggle"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    (fixture.nativeElement.querySelector('[data-test="range-filter-clear"]') as HTMLButtonElement).click();
    expect(fixture.componentInstance.pageIndex()).toBe(3);
  });

  it('Close on the checklist popup puts focus back on the button that opened it', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    const toggle = fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement;
    toggle.click();
    await fixture.whenStable();
    const close = button(fixture.nativeElement, 'Close');
    close.focus();

    close.click();
    await fixture.whenStable();

    expect(listOf(fixture).multiPopupOpen()).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  it('Escape in the checklist popup puts focus back on the button that opened it', async () => {
    const fixture = TestBed.createComponent(MultiFilterHost);
    await fixture.whenStable();
    const toggle = fixture.nativeElement.querySelector('[data-test="multi-filter-toggle"]') as HTMLButtonElement;
    toggle.click();
    await fixture.whenStable();
    const box = fixture.nativeElement.querySelector('[data-test="multi-filter-wrap"] input[type="checkbox"]') as HTMLInputElement;
    box.focus();

    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();

    expect(listOf(fixture).multiPopupOpen()).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  it('Close on the range popup puts focus back on the button that opened it', async () => {
    const fixture = TestBed.createComponent(RangeFilterHost);
    await fixture.whenStable();
    const toggle = fixture.nativeElement.querySelector('[data-test="range-filter-toggle"]') as HTMLButtonElement;
    toggle.click();
    await fixture.whenStable();
    const close = button(fixture.nativeElement, 'Close');
    close.focus();

    close.click();
    await fixture.whenStable();

    expect(listOf(fixture).multiPopupOpen()).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  async function bulkFixture(selectAll: boolean) {
    const fixture = TestBed.createComponent(SelectAllHost);
    const running = signal(false);
    const run = vi.fn();
    const config = fixture.componentInstance.config;
    const [sel, ...rest] = config.columns;
    fixture.componentInstance.config = {
      ...config,
      columns: [selectAll ? sel : { ...sel, checkbox: { selectedKeys: sel.checkbox!.selectedKeys } }, ...rest],
      bulkActions: [{ label: 'Delete', run }],
      bulkRunning: running,
    };
    fixture.componentInstance.selected.set(new Set(['two']));
    await fixture.whenStable();
    return { fixture, running, run };
  }

  it('a bulk action stays focusable while one runs and ignores the press', async () => {
    const { fixture, running, run } = await bulkFixture(true);
    running.set(true);
    await fixture.whenStable();
    const del = fixture.nativeElement.querySelector('[data-test="bulk-action-Delete"]') as HTMLButtonElement;
    expect(isOff(del)).toBe(true);
    del.click();
    expect(run).not.toHaveBeenCalled();
  });

  it('Clear in the bulk-action bar puts focus on Select all', async () => {
    const { fixture } = await bulkFixture(true);
    const clear = fixture.nativeElement.querySelector('[data-test="bulk-clear"]') as HTMLButtonElement;
    clear.focus();

    clear.click();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('[data-test="bulk-action-bar"]')).toBeNull();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-test="select-all"]'));
  });

  it('Clear in the bulk-action bar puts focus on the first row checkbox when there is no Select all', async () => {
    const { fixture } = await bulkFixture(false);
    const clear = fixture.nativeElement.querySelector('[data-test="bulk-clear"]') as HTMLButtonElement;
    clear.focus();

    clear.click();
    await fixture.whenStable();

    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[data-test="row-checkbox"]'));
  });
});

function listOf<H>(fixture: ReturnType<typeof TestBed.createComponent<H>>) {
  return fixture.debugElement.children[0].componentInstance as SignalListComponent<any>;
}

// Keyboard groups (rules 4–6 of the keyboard access plan): each row or card
// is one group. After its last stop a choice moves on to the next group or
// back to the top of this one; the last group offers the first instead, and
// a stop after the paging controls goes back to the first group too. Shown
// only while focused, and only when the page has more than one row.
describe('SignalListComponent end-of-row choice', () => {
  const buttons = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>('[data-row-choice] button')];
  const labels = (el: Element) => buttons(el).map(b => b.textContent?.trim());

  async function render(extra: Partial<SignalListConfig<{ name: string }>> = {}, items = ['one', 'two', 'three']) {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.items.set(items.map(name => ({ name })));
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      totalFilteredResults: signal(items.length).asReadonly(),
      ...extra,
    };
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }
  const rows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-test="row"]')];

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('ends each row with Next and Back to top, and the last row with Back to first', async () => {
    const root = await render({ itemName: 'app' });
    const [one, two, three] = rows(root);
    expect(labels(one)).toEqual(['Next app: two', 'Back to top of this app']);
    expect(labels(two)).toEqual(['Next app: three', 'Back to top of this app']);
    expect(labels(three)).toEqual(['Back to first app', 'Back to top of this app']);
  });

  it('calls the thing an item when the list does not name it', async () => {
    const root = await render();
    expect(labels(rows(root)[0])).toEqual(['Next item: two', 'Back to top of this item']);
  });

  // Findings of one app: the title alone is the same on every row.
  it('names the next row as the list says, when its title is not enough', async () => {
    const root = await render({ itemName: 'finding', rowName: r => `web-app, ${r.name}` });
    expect(labels(rows(root)[0])[0]).toBe('Next finding: web-app, two');
  });

  it('puts the choice after the row\'s last control', async () => {
    const root = await render({
      columns: [
        { header: 'Name', kind: 'link', link: r => ['/x', r.name], render: r => r.name },
        { header: 'Note', render: () => 'note' },
      ],
    });
    const row = rows(root)[0];
    const stops = [...row.querySelectorAll<HTMLElement>('a[href], button')];
    expect(stops.at(-2)!.closest('[data-row-choice]')).not.toBeNull();
    expect(stops[0].closest('[data-row-choice]')).toBeNull();
    expect(row.querySelector('td:last-child [data-row-choice]')).not.toBeNull();
  });

  it('shows the choice only while focus is in it', async () => {
    const root = await render();
    const choice = rows(root)[0].querySelector('[data-row-choice]')!;
    expect(choice.classList).toContain('sr-only');
    expect(choice.classList).toContain('focus-within:not-sr-only');
  });

  it('moves focus to the first control of the next row, the top of this row and the first row', async () => {
    const root = await render({
      columns: [{ header: 'Name', kind: 'link', link: r => ['/x', r.name], render: r => r.name }],
    });
    const [one, two, three] = rows(root);
    const link = (row: HTMLElement) => row.querySelector('a')!;
    buttons(one)[0].click();
    expect(document.activeElement).toBe(link(two));
    buttons(two)[1].click();
    expect(document.activeElement).toBe(link(two));
    buttons(three)[0].click();
    expect(document.activeElement).toBe(link(one));
  });

  // A row of text only still gets focus, so a screen reader reads it.
  it('focuses a row with no control itself', async () => {
    const root = await render();
    const [one, two] = rows(root);
    buttons(one)[0].click();
    expect(document.activeElement).toBe(two);
  });

  it('adds Back to first after the paging controls', async () => {
    const root = await render({ itemName: 'app' });
    const back = root.querySelector<HTMLButtonElement>('[data-test="back-to-first"]')!;
    expect(back.textContent?.trim()).toBe('Back to first app on this page');
    expect(back.classList).toContain('sr-only');
    const last = root.querySelector('[aria-label="Last page"]')!;
    expect(last.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    back.click();
    expect(document.activeElement).toBe(rows(root)[0]);
  });

  it('leaves the choice out when the page shows one row', async () => {
    const root = await render({}, ['one']);
    expect(root.querySelector('[data-row-choice]')).toBeNull();
    expect(root.querySelector('[data-test="back-to-first"]')).toBeNull();
  });

  // The rows describe one thing (the autoscaler metric cards of one app).
  it('leaves the choice out when the rows are one group', async () => {
    const root = await render({ rowGroups: false });
    expect(root.querySelector('[data-row-choice]')).toBeNull();
    expect(root.querySelector('[data-test="back-to-first"]')).toBeNull();
  });

  it('gives each card the same choice', async () => {
    const root = await render({ itemName: 'app', viewMode: signal<'table' | 'card'>('card') });
    const cards = [...root.querySelectorAll<HTMLElement>('[data-test="card"]')];
    expect(labels(cards[0])).toEqual(['Next app: two', 'Back to top of this app']);
    expect(labels(cards[2])).toEqual(['Back to first app', 'Back to top of this app']);
    buttons(cards[0])[0].click();
    expect(document.activeElement).toBe(cards[1]);
  });

  // A card is narrower than the two buttons: the choice wraps inside the
  // card along its bottom, where a row's sits at the row's right.
  it('keeps a card\'s choice inside the card', async () => {
    const card = (await render({ viewMode: signal<'table' | 'card'>('card') })).querySelector('[data-row-choice]')!;
    expect(card.classList).toContain('focus-within:bottom-2');
    expect(card.classList).toContain('focus-within:flex-wrap');
    document.body.innerHTML = '';
    const row = (await render()).querySelector('[data-row-choice]')!;
    expect(row.classList).not.toContain('focus-within:bottom-2');
    expect(row.classList).toContain('focus-within:right-2');
  });
});

// A compact list (the Add Route picker) has no paging bar until there is
// something to page.
describe('SignalListComponent hidePagerWhenSingle', () => {
  async function render(rows: number, size: number) {
    const fixture = TestBed.createComponent(Host);
    const pageSize = signal(size);
    fixture.componentInstance.config = {
      ...fixture.componentInstance.config,
      hidePagerWhenSingle: true,
      pageSizeOptions: [5, 10, 25],
      pageSize,
      totalFilteredResults: signal(rows).asReadonly(),
      totalPages: computed(() => Math.ceil(rows / pageSize())),
    };
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    return { fixture, pageSize, select: () => (fixture.nativeElement as HTMLElement).querySelector<HTMLSelectElement>('[data-test="page-size"]') };
  }
  afterEach(() => {
    document.body.innerHTML = '';
  });

  // The bar went with the choice of a size that fits every row: focus was
  // lost and the size could not be set back (SC 3.2.2, 2.4.3).
  it('keeps the bar, and focus on its size, when the size chosen fits every row', async () => {
    const { fixture, pageSize, select } = await render(6, 5);
    const before = select()!;
    before.focus();
    before.value = '10';
    before.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(pageSize()).toBe(10);
    expect(select()).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it('has no bar when every row fits the smallest size', async () => {
    expect((await render(5, 5)).select()).toBeNull();
    expect((await render(5, 10)).select()).toBeNull();
  });
});
