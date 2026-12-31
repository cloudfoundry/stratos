import { ChangeDetectionStrategy, Component, ElementRef, HostAttributeToken, computed, effect, inject, input, linkedSignal, output, resource, viewChild } from '@angular/core';
import { AuthSignalService, SignalListColumn, SignalListComponent, lowestFirst } from '@stratosui/core';
import { App, DROPLET_GROUPS, Filters, Foundation, MergedRow, Outcome, PAGE_SIZE, RowMerger, VulnscanHost, compareRows, queriesFor, readsOn, severityRank } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { focusAfterRetry } from '../page-access';
import { MissingCf, coverageLines } from './coverage';
import { countOf, noneIn } from './current-droplets';
import { ListReport, NAME_SORTS, READING_ROWS, VERSION_SORTS, allFailed, counted, rowList, severityPill, titleColumns } from './lists';
import { PAGE_STATISTICS } from './page-statistics';
import { StatisticsComponent } from './statistics.component';

/** The rows a list holds when the operator set no other number (UI_LIST_MAX_SIZE). */
const LIST_SIZE = 10_000;

const formatted = (n: number) => n.toLocaleString('en-US');

interface Query {
  foundations: Foundation[];
  filters: Filters;
}

/** What the list shows of a query. */
interface Shown {
  query: Query | undefined;
  rows: MergedRow[];
  /** The query's rows, listed or not. */
  total: number;
  /** `first`: the first rows, while the rest is read. `maxed`: the first rows of more than the list size. */
  part: 'first' | 'maxed' | 'all';
  incomplete: Outcome<never>[];
}

/** In one order, whichever the scanner gives them in. */
const enginesOf = (r: MergedRow) => [...(r.engines ?? [])].sort().join(', ');

const NOTHING: Shown = { query: undefined, rows: [], total: 0, part: 'all', incomplete: [] };

/**
 * The findings as rows, one per app, droplet, vulnerability and package,
 * over every CF the filters keep. It reads every row when there are no
 * more than the list size, as Stratos's other lists do, and the first
 * ones otherwise.
 *
 * With the attribute `one-app` it is the list of the one app its filters
 * name, on that app's own page: it lists those of the app's current
 * droplets, leaves out whose the findings are, and keeps its sort, columns
 * and page size apart.
 */
@Component({
  selector: 'app-vulnscan-by-app-view',
  standalone: true,
  imports: [SignalListComponent, StatisticsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col min-h-96 flex-1', '[attr.aria-busy]': "list().state() === 'updating' || null" },
  template: `
    @if (alone) {
      <!-- For screen readers only, and here from the start: they announce a text that comes into a region they already have. -->
      <p role="status" class="sr-only" data-test="list-said">{{ said() }}</p>
    }
    <div [class]="maxed() || brokenOff().length > 0 ? noticeClass : ''">
      @for (line of brokenOff(); track line) {
        <p data-test="broken-off">{{ line }}</p>
      }
      @if (brokenOff().length > 0) {
        <button #again type="button" class="btn btn-secondary" data-test="read-again"
                [attr.aria-disabled]="loading() || null" (click)="readAgain()">Retry</button>
      }
      <p data-test="maxed">{{ maxedText() }}</p>
      @if (maxed() && allowAll()) {
        <button #loadAll type="button" class="btn btn-secondary" data-test="load-all"
                [attr.aria-disabled]="loading() || null" (click)="readAll()">Load all</button>
      }
    </div>
    <div #body tabindex="-1" role="group" aria-label="Findings" class="flex flex-col flex-1 min-h-0 outline-none">
      <p data-test="page-reading" [class]="list().unread() ? 'mb-2 text-sm text-content-text' : ''">{{ list().unread() ? readingRows : '' }}</p>
      <app-signal-list [config]="list()">
        <ng-template #statistics let-columns>
          <app-vulnscan-statistics kind="app" [columns]="columns" [list]="list()" [part]="shown().part" [foundations]="foundations()" [filters]="filters()" [missing]="missing()" />
        </ng-template>
      </app-signal-list>
    </div>
  `,
})
export class ByAppViewComponent {
  readonly foundations = input.required<Foundation[]>();
  readonly filters = input.required<Filters>();
  /** The CFs the filters name that were not asked. */
  readonly missing = input<MissingCf[]>([]);
  /** The CFs (by API URL) that the page itself says gave no answer: the list has no line of its own for one that gave it no row. */
  readonly named = input<ReadonlySet<string>>(new Set());
  /** With `one-app`: the app's current droplets. */
  readonly droplets = input<App['running']>([]);
  /** The page itself has the one title that every row would repeat. */
  readonly titleAbove = input(false);
  readonly changed = output<ListReport>();
  /** That the list holds the first rows only, for the page to say; empty when it holds them all. */
  readonly maxedChange = output<string>();
  /** The person asks again, after no CF answered. */
  readonly retried = output<void>();

  /** An attribute, not an input: the list takes its name and its first sort before inputs have values. */
  private readonly oneApp = inject(new HostAttributeToken('one-app'), { optional: true }) !== null;
  private readonly host: VulnscanHost = inject(VULNSCAN_HOST);
  private readonly session = inject(AuthSignalService).sessionData;
  /** Not on the Vulnerabilities page, which itself says what the list lacks and how it is read. */
  protected readonly alone = !inject(PAGE_STATISTICS, { optional: true });
  private readonly again = viewChild<ElementRef<HTMLElement>>('again');
  private readonly loadAll = viewChild<ElementRef<HTMLElement>>('loadAll');
  private readonly body = viewChild.required<ElementRef<HTMLElement>>('body');

  protected readonly readingRows = READING_ROWS;
  protected readonly noticeClass = 'mb-2 flex flex-wrap items-center gap-3 rounded border border-warning-400 bg-warning-50 px-3 py-2 '
    + 'text-sm text-content-text dark:border-warning-600 dark:bg-warning-900/40';
  protected readonly allowAll = computed(() => !!this.session()?.config?.listAllowLoadMaxed);

  private readonly query = computed<Query>(() => ({ foundations: this.foundations(), filters: this.filters() }));
  private readonly wantsAll = linkedSignal({ source: this.query, computation: () => false });
  private readonly size = computed(() => {
    const set = this.session()?.config?.listMaxSize ?? 0;
    return this.wantsAll() ? Infinity : set > 0 ? set : LIST_SIZE;
  });

  // The first page of each CF gives the total, which says how far to read.
  private readonly start = resource({
    params: () => this.query(),
    loader: async ({ params, abortSignal }) => {
      let merger = new RowMerger(this.host, params.foundations, params.filters);
      let page = await merger.more(abortSignal);
      // The current droplet of an app that does not run is in another
      // group than `running`, as are the app's older droplets.
      const [droplets, total] = [this.droplets().map(d => d.droplet_guid), countOf(this.droplets())];
      if (page.incomplete.length === 0 && page.total < total) {
        merger = new RowMerger(this.host, params.foundations, { ...params.filters, droplets: [...DROPLET_GROUPS] }, compareRows, { droplets, total });
        do {
          page = await merger.more(abortSignal);
        } while (!page.done && page.rows.length === 0);
      }
      return { query: params, merger, page };
    },
  });
  private readonly rest = resource({
    params: () => {
      const start = this.start.hasValue() ? this.start.value() : undefined;
      return start && readsOn(start.page, this.size()) ? { ...start, size: this.size() } : undefined;
    },
    loader: async ({ params, abortSignal }) => ({ query: params.query, page: await params.merger.read(params.size, abortSignal) }),
  });
  protected readonly loading = computed(() => this.start.isLoading() || this.rest.isLoading());

  /** The read so far; nothing before its first page. */
  private readonly read = computed<Shown | undefined>(() => {
    const error = this.start.error() ?? this.rest.error();
    if (error) {
      return { ...NOTHING, query: this.query(), incomplete: allFailed(this.foundations(), this.filters(), error) };
    }
    const at = this.rest.hasValue() ? this.rest.value() : this.start.hasValue() ? this.start.value() : undefined;
    if (!at) {
      return undefined;
    }
    const { query, page } = at;
    const part = page.done ? 'all' : readsOn(page, this.size()) ? 'first' : 'maxed';
    return { query, part, total: page.total, incomplete: page.incomplete, rows: part === 'maxed' ? page.rows.slice(0, PAGE_SIZE) : page.rows };
  });

  // The rows last shown stay until the next ones are all there. With none
  // to keep, the first rows show while the rest is read.
  protected readonly shown = linkedSignal<Shown | undefined, Shown>({
    source: this.read,
    computation: (now, previous) => {
      const before = previous?.value ?? NOTHING;
      return !now || (now.part === 'first' && before.part !== 'first' && before.rows.length > 0) ? before : now;
    },
  });
  private readonly rows = computed(() => this.shown().rows);
  private readonly titles = titleColumns(this.rows);

  protected readonly maxed = computed(() => this.shown().part === 'maxed');
  protected readonly maxedText = computed(() => (this.maxed()
    ? `There are ${formatted(this.shown().total)} findings. The first ${formatted(PAGE_SIZE)} are listed.${this.alone ? '' : ' Narrow the filters to list them all.'}`
    : ''));

  // Rows equal in every field the API gives (the scanner's component key
  // is not one) still need keys of their own.
  private readonly keys = computed(() => {
    const keys = new Map<MergedRow, string>();
    const seen = new Map<string, number>();
    for (const r of this.rows()) {
      const base = [r.foundation, r.app_guid, r.droplet_guid, r.vuln_id, r.package, r.installed].join('|');
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      keys.set(r, n === 0 ? base : `${base}#${n}`);
    }
    return keys;
  });

  /** Each finding then says whose it is. The rows can be of a deployment that began after the droplets were read. */
  private readonly severalDroplets = computed(() => this.droplets().length > 1 || new Set(this.rows().map(r => r.droplet_guid)).size > 1);

  /** The first columns: whose a finding is. */
  private readonly whose = computed<SignalListColumn<MergedRow>[]>(() => {
    if (this.oneApp) {
      return this.severalDroplets() ? [{ header: 'Droplet', key: 'droplet', render: r => r.droplet_guid, widthHint: '19rem' }] : [];
    }
    return [
      {
        header: 'App', key: 'app', sortField: 'app_name', sorts: NAME_SORTS, kind: 'link',
        render: r => r.app_name,
        link: r => [this.host.links.app(r.foundation, r.app_guid)],
        widthHint: '12rem',
      },
      {
        header: 'Org / space', key: 'place', sortField: r => `${r.org_name} / ${r.space_name}`, sorts: NAME_SORTS,
        render: r => `${r.org_name} / ${r.space_name}`,
        widthHint: '12rem',
      },
      {
        header: 'Cloud Foundry', key: 'cf', sortField: r => this.cfName(r.foundation), sorts: NAME_SORTS,
        render: r => this.cfName(r.foundation),
        widthHint: '10rem',
      },
    ];
  });

  readonly list = rowList<MergedRow>({
    rows: this.rows,
    count: computed(() => (this.shown().part === 'first' ? this.shown().total : this.rows().length)),
    loading: this.loading,
    query: computed(() => this.shown().query),
    asked: computed(() => {
      const query = this.shown().query;
      return query ? queriesFor(query.filters, query.foundations).length : 0;
    }),
    failed: computed(() => this.shown().incomplete),
    whole: computed(() => this.shown().part === 'all'),
    outdated: computed(() => this.shown().query !== this.query()),
    reload: () => void this.start.reload(),
  }, {
    key: this.oneApp ? 'app-findings' : 'by-app',
    defaultSort: this.oneApp
      ? { field: 'severity', direction: 'desc', then: [{ field: 'vuln', direction: 'asc' }] }
      : { field: 'cf', direction: 'asc' },
    columns: computed(() => [
      ...this.whose(),
      {
        header: 'Vulnerability', key: 'vuln', sortField: 'vuln_id',
        render: r => r.vuln_id,
        externalLink: r => (r.link?.startsWith('https://') ? r.link : null),
        copyValue: r => r.vuln_id,
        widthHint: '15rem',
      },
      ...(this.titleAbove() ? [] : this.titles()),
      { header: 'Severity', key: 'severity', sortField: r => severityRank(r.severity), kind: 'pill', render: r => r.severity, pillColor: r => severityPill(r.severity), widthHint: '7rem' },
      {
        header: 'Package', key: 'package', sortField: r => `${r.package} ${r.installed}`, sorts: NAME_SORTS,
        render: r => `${r.package} ${r.installed}`,
        widthHint: '14rem',
      },
      // The lowest version with the fix first: the list sorts by it.
      { header: 'Fixed in', key: 'fixed', sortField: r => r.fixed || null, sorts: VERSION_SORTS, render: r => lowestFirst(r.fixed) || 'no fix known', widthHint: '8rem' },
      { header: 'Reported by', key: 'engines', sortField: r => enginesOf(r), render: r => enginesOf(r), widthHint: '8rem' },
    ]),
    getRowKey: r => this.keys().get(r) ?? '',
    itemName: 'finding',
    rowName: r => (this.oneApp
      ? `${r.vuln_id}, ${r.package} ${r.installed}${this.severalDroplets() ? `, droplet ${r.droplet_guid}` : ''}`
      : `${r.app_name}, ${r.vuln_id}`),
    emptyMessage: computed(() => (this.oneApp ? noneIn(this.droplets()) : this.alone ? 'No findings listed' : 'No vulnerabilities found for these filters')),
    loadingMessage: 'Reading vulnerabilities…',
    missing: this.missing,
    changed: this.changed,
    retried: this.retried,
    totals: rows => ({
      app: counted(new Set(rows.map(r => `${r.foundation}|${r.app_guid}`)).size, 'app'),
      vuln: counted(rows.length, 'finding'),
    }),
  });

  /** One line per CF whose rows are not all here. */
  protected readonly brokenOff = computed(() => {
    const { failed, unanswered } = this.list();
    const unnamed = failed().filter(o => (!o.ok && o.partial) || !this.named().has(o.foundation.apiUrl));
    return this.alone && !unanswered() ? coverageLines([], unnamed, [], [], new Set()) : [];
  });
  /** What a screen reader hears of the list: how it is read, then what it lacks. */
  protected readonly said = computed(() => {
    const { state, unread, unanswered, errorMessage } = this.list();
    if (state() !== 'ready') {
      return unread() ? READING_ROWS : state() === 'updating' ? 'Updating the list…' : '';
    }
    if (unanswered()) {
      return errorMessage ?? '';
    }
    return [...this.brokenOff(), this.maxedText()].filter(Boolean).join('. ');
  });

  constructor() {
    effect(() => this.maxedChange.emit(this.maxedText()));
    // Load all goes once everything is read, and Retry once nothing is
    // missing: focus on them moves to the list.
    focusAfterRetry(this.maxed, this.loadAll, this.body);
    focusAfterRetry(() => this.brokenOff().length > 0, this.again, this.body);
  }

  protected readAll(): void {
    if (!this.loading()) {
      this.wantsAll.set(true);
    }
  }

  /** Reads the list anew, unless it is being read. */
  readAgain(): void {
    if (!this.loading()) {
      this.start.reload();
    }
  }

  private cfName(id: string): string {
    return this.foundations().find(f => f.id === id)?.name ?? id;
  }
}
