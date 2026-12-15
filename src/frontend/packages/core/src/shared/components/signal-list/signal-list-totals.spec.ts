import { beforeEach, describe, expect, it } from 'vitest';
import { Component, WritableSignal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SignalListComponent } from './signal-list.component';
import type { SignalListColumn, SignalListConfig, SignalListSort, SignalListTotals, SignalListViewMode } from './signal-list.component';

interface Row { name: string; apps: number; note: string }

const COLUMNS: SignalListColumn<Row>[] = [
  { header: 'Name', key: 'name', sortField: 'name', render: r => r.name },
  { header: 'Note', render: r => r.note },
  { header: 'Apps', key: 'apps', sortField: 'apps', render: r => String(r.apps) },
];

@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `<app-signal-list [config]="config()" />`,
})
class Host {
  readonly rows = signal<Row[]>([{ name: 'one', apps: 2, note: 'a' }, { name: 'two', apps: 3, note: 'b' }]);
  readonly count = signal(2);
  readonly sort: WritableSignal<SignalListSort> = signal({ field: 'name', direction: 'asc' });
  readonly viewMode = signal<SignalListViewMode>('table');
  readonly totals = signal<SignalListTotals | undefined>({ label: 'Total, all rows', values: { apps: '5' } });
  readonly config = signal<SignalListConfig<Row>>({
    pagedItems: this.rows,
    totalFilteredResults: this.count,
    totalPages: signal(1),
    pageIndex: signal(0),
    pageSize: signal(10),
    isAnyLoading: signal(false),
    errorsByCnsi: signal(new Map<string, unknown>()),
    columns: COLUMNS,
    getRowKey: r => r.name,
    sort: this.sort,
    viewMode: this.viewMode,
    totals: this.totals,
  });
}

beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

async function create(): Promise<{ fixture: ComponentFixture<Host>; host: Host; element: HTMLElement }> {
  const fixture = TestBed.createComponent(Host);
  await fixture.whenStable();
  return { fixture, host: fixture.componentInstance, element: fixture.nativeElement };
}

const cells = (row: Element) => Array.from(row.children).map(c => c.textContent!.trim());

describe('SignalListComponent totals row', () => {
  it('puts each total under its column, in a row headed by the label', async () => {
    const { element } = await create();
    const row = element.querySelector('table > tfoot > tr[data-test="totals-row"]')!;

    expect(cells(row)).toEqual(['Total, all rows', '', '5']);
    expect(cells(row)).toHaveLength(element.querySelectorAll('thead th').length);
    const head = row.querySelector('th')!;
    expect(head.getAttribute('scope')).toBe('row');
    expect(head).toBe(row.firstElementChild);
    // Theme colours only, which follow dark mode.
    expect(element.querySelector('tfoot')!.className).toContain('bg-content-secondary');
    expect(element.querySelector('tfoot')!.className).toContain('text-content-text');
  });

  it('keeps the cells under their columns beside control columns', async () => {
    const { fixture, host, element } = await create();
    host.config.update(c => ({
      ...c,
      columns: [
        { header: '', key: 'select', kind: 'checkbox', render: () => '', checkbox: { selectedKeys: signal<ReadonlySet<string>>(new Set()) } },
        ...COLUMNS,
        { header: '', key: 'actions', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => {} }] },
      ],
    }));
    await fixture.whenStable();

    const row = element.querySelector('[data-test="totals-row"]')!;
    expect(element.querySelectorAll('thead th')).toHaveLength(5);
    expect(cells(row)).toEqual(['', '', 'Total, all rows', '', '5']);
  });

  it('stays last when the rows are sorted, and is no row of the list', async () => {
    const { fixture, host, element } = await create();
    host.rows.update(rows => [...rows].reverse());
    host.sort.set({ field: 'name', direction: 'desc' });
    await fixture.whenStable();

    expect(element.querySelector('table')!.lastElementChild!.tagName).toBe('TFOOT');
    expect(element.querySelectorAll('[data-test="row"]')).toHaveLength(2);
    expect(element.querySelectorAll('[data-row-group]')).toHaveLength(2);
  });

  it('gives the totals as one line under the cards', async () => {
    const { fixture, host, element } = await create();
    host.totals.set({ label: 'Total, all rows', values: { apps: '5', Note: '7' } });
    expect(element.querySelector('[data-test="totals-line"]')).toBeNull();

    host.viewMode.set('card');
    await fixture.whenStable();
    const line = element.querySelector('[data-test="totals-line"]')!;
    expect(line.textContent!.trim()).toBe('Total, all rows: Note 7, Apps 5');
    expect(element.querySelector('[data-test="card-grid"]')!.nextElementSibling).toBe(line);
    expect(element.querySelector('tfoot')).toBeNull();
  });

  it('has no totals while the config gives none, or for a list without rows', async () => {
    const { fixture, host, element } = await create();
    const shown = () => element.querySelectorAll('tfoot, [data-test="totals-line"]').length;
    expect(shown()).toBe(1);

    host.rows.set([]);
    host.count.set(0);
    await fixture.whenStable();
    expect(shown()).toBe(0);
    host.viewMode.set('card');
    await fixture.whenStable();
    expect(shown()).toBe(0);

    host.rows.set([{ name: 'one', apps: 2, note: 'a' }]);
    host.count.set(1);
    host.totals.set(undefined);
    await fixture.whenStable();
    expect(shown()).toBe(0);
    host.viewMode.set('table');
    await fixture.whenStable();
    expect(shown()).toBe(0);
  });

  // The markup of every list that does not ask for totals stays as it was.
  it('adds only its own row to the list', async () => {
    const { fixture, host, element } = await create();
    // Markup without Angular's comment nodes, and optionally without the tfoot.
    const markup = (dropTfoot = false) => {
      const copy = element.cloneNode(true) as HTMLElement;
      const walker = document.createTreeWalker(copy, NodeFilter.SHOW_COMMENT);
      const comments: Node[] = [];
      while (walker.nextNode()) {
        comments.push(walker.currentNode);
      }
      comments.forEach(c => c.parentNode?.removeChild(c));
      if (dropTfoot) {
        copy.querySelectorAll('tfoot').forEach(t => t.remove());
      }
      return copy.innerHTML;
    };
    const withTotals = markup();
    expect(withTotals).toContain('<tfoot');
    const withTotalsMinusFoot = markup(true);
    host.config.update(({ totals: _totals, ...c }) => c);
    await fixture.whenStable();

    const without = markup();
    expect(without).not.toContain('tfoot');
    expect(withTotalsMinusFoot).toBe(without);
  });
});
