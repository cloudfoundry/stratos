import { beforeEach, describe, expect, it } from 'vitest';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import type { SignalListColumnState } from './signal-list-columns';
import { SignalListComponent } from './signal-list.component';
import type { SignalListColumn, SignalListConfig, SignalListSort, SignalListTotals, SignalListViewMode } from './signal-list.component';

interface Row { name: string; apps: number }

const COLUMNS: SignalListColumn<Row>[] = [
  { header: '', key: 'menu', kind: 'actions', render: () => '', actions: () => [{ label: 'Delete', invoke: () => undefined }] },
  { header: 'Name', key: 'name', sortField: 'name', render: r => r.name },
  { header: 'Apps', key: 'apps', sortField: 'apps', render: r => String(r.apps) },
  { header: 'Route', key: 'route', render: () => 'r' },
];

@Component({
  standalone: true,
  imports: [SignalListComponent],
  template: `
    <app-signal-list [config]="config()">
      <ng-template #statistics let-columns>
        <p data-test="mine">@for (c of columns; track c.key) {{{ c.key }}={{ c.header }};}</p>
      </ng-template>
    </app-signal-list>
  `,
})
class Host {
  readonly on = signal(false);
  readonly count = signal(1);
  readonly loading = signal(false);
  readonly errors = signal(new Map<string, unknown>());
  readonly viewMode = signal<SignalListViewMode>('table');
  readonly columns = signal<SignalListColumnState>({});
  readonly config = signal<SignalListConfig<Row>>({
    pagedItems: signal([{ name: 'one', apps: 2 }]),
    totalFilteredResults: this.count,
    totalPages: signal(1),
    pageIndex: signal(0),
    pageSize: signal(10),
    isAnyLoading: this.loading,
    errorsByCnsi: this.errors,
    columns: COLUMNS,
    getRowKey: r => r.name,
    sort: signal<SignalListSort>({ field: 'name', direction: 'asc' }),
    sortUi: signal({ open: true }),
    multiSort: true,
    viewMode: this.viewMode,
    totals: signal<SignalListTotals | undefined>({ label: 'Total', values: { apps: '2' } }),
    columnState: this.columns,
    statistics: { on: this.on, choose: on => this.on.set(on) },
  });
}

describe('SignalListComponent statistics', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([])] }));

  async function create() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const one = (test: string) => root.querySelector<HTMLElement>(`[data-test="${test}"]`);
    const all = (test: string) => Array.from(root.querySelectorAll<HTMLElement>(`[data-test="${test}"]`));
    const click = async (element: HTMLElement | null) => {
      element!.click();
      await fixture.whenStable();
    };
    return { fixture, host: fixture.componentInstance, one, all, click };
  }

  const TABLE_ONLY = ['row', 'multi-sort-controls', 'sort-options', 'view-toggle', 'totals-row', 'page-size'];

  it('puts what the page projects in place of the rows, and what goes with them away', async () => {
    const { host, one, click } = await create();
    expect(TABLE_ONLY.filter(test => !one(test))).toEqual([]);
    expect(one('mine')).toBeNull();
    expect(one('show-table')!.getAttribute('aria-pressed')).toBe('true');

    await click(one('show-statistics'));
    expect(host.on()).toBe(true);
    expect(TABLE_ONLY.filter(test => one(test))).toEqual([]);
    expect(one('mine')!.textContent).toBe('name=Name;apps=Apps;route=Route;');
    expect([one('show-table'), one('show-statistics')].map(b => b!.getAttribute('aria-pressed'))).toEqual(['false', 'true']);

    await click(one('show-table'));
    expect(TABLE_ONLY.filter(test => !one(test))).toEqual([]);
  });

  it('gives the columns on show, in their order', async () => {
    const { host, fixture, one } = await create();
    host.on.set(true);
    host.columns.set({ table: { order: ['route', 'apps'], hidden: ['apps'] } });
    await fixture.whenStable();
    expect(one('mine')!.textContent).toBe('name=Name;route=Route;');
  });

  it('names the cards, not a table, when the list shows cards', async () => {
    const { host, fixture, one } = await create();
    host.viewMode.set('card');
    await fixture.whenStable();
    expect(one('show-table')!.textContent!.trim()).toBe('Cards');
    expect(one('totals-line')).not.toBeNull();
    host.on.set(true);
    await fixture.whenStable();
    expect(one('mine')).not.toBeNull();
    expect(one('card')).toBeNull();
    expect(one('totals-line')).toBeNull();
  });

  it('keeps what the list says while it loads, after a failure and without rows', async () => {
    const { host, fixture, one } = await create();
    host.on.set(true);
    host.count.set(0);
    await fixture.whenStable();
    expect(one('empty')).not.toBeNull();
    host.errors.set(new Map([['a', 'x']]));
    await fixture.whenStable();
    expect(one('empty-error')).not.toBeNull();
    host.loading.set(true);
    await fixture.whenStable();
    expect(one('loading')).not.toBeNull();
    expect(one('mine')).toBeNull();
  });

  it('leaves out of the Columns panel what only a table has', async () => {
    const { host, fixture, one, all, click } = await create();
    host.on.set(true);
    await fixture.whenStable();
    await click(one('columns-toggle'));
    expect(one('columns-panel')!.textContent).toContain('Ticked columns have a card.');
    expect(one('columns-panel')!.querySelector('h3')).toBeNull();
    expect(['column-fix', 'column-wider', 'column-narrower', 'column-fit', 'column-wrap', 'column-align', 'columns-note'].filter(test => one(test))).toEqual([]);
    expect(all('column-row')).toHaveLength(3);

    // The groups stay, as a column moves within its own.
    host.columns.set({ table: { fixed: [] } });
    await fixture.whenStable();
    expect(one('columns-panel')!.textContent).not.toContain('None');
  });

  it('is not there for a list that does not have it', async () => {
    const { host, fixture, one } = await create();
    host.on.set(true);
    host.config.update(({ statistics: _none, ...config }) => config);
    await fixture.whenStable();
    expect(one('show-statistics')).toBeNull();
    expect(one('mine')).toBeNull();
    expect(one('row')).not.toBeNull();
  });
});
