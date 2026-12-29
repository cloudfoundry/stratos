import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, resource, viewChild } from '@angular/core';
import { PageHeaderComponent, SignalListComponent } from '@stratosui/core';
import { Foundation, UnreadPrograms, loadUnread, uniqueFoundations } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { coverageLine, isAbort } from '../vulnerabilities/coverage';
import { lastRead } from '../vulnerabilities/last-read';
import { NAME_SORTS, counted, rowList } from '../vulnerabilities/lists';

type Droplet = UnreadPrograms['droplets'][number];

/** One program, or what is known of those of a droplet that the scanner did not list. */
interface UnreadRow {
  foundation: Foundation;
  droplet: Droplet;
  program: string;
  file: string;
  reason: string;
}

function rowsOf(foundation: Foundation, droplet: Droplet): UnreadRow[] {
  const { programs, programs_total: total } = droplet;
  const listed = programs.map(({ name, file, reason }) => ({ foundation, droplet, program: name, file, reason }));
  const rest = total - programs.length;
  const other = (program: string) => [{ foundation, droplet, program, file: '', reason: '' }];
  if (total === 0 && programs.length === 0) {
    return other('not known yet');
  }
  return rest <= 0 ? listed : [...listed, ...other(programs.length > 0 ? `${rest} more, not listed` : `${counted(rest, 'program')}, not listed`)];
}

/** The programs the scanners could not check, each with its app: for someone to look at, and stop the app if they have to. */
@Component({
  selector: 'app-vulnscan-unread-page',
  standalone: true,
  imports: [PageHeaderComponent, SignalListComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-page-header>
      <h1 #heading tabindex="-1" class="outline-none">Programs that could not be read</h1>
    </app-page-header>

    <div class="flex-1 min-h-0 p-4 flex flex-col gap-4 text-content-text">
      <p data-test="unread-about" class="text-sm">Not checked does not mean harmful: the scanner found these programs in running droplets, and could not tell their version. Their vulnerabilities are not known. The list has the apps you can see.</p>
      @if (canRetry()) {
        <div class="flex flex-wrap items-center gap-3">
          <p role="alert" data-test="load-error" class="text-sm text-danger-700 dark:text-danger-300">{{ reading() ? '' : failure() }}</p>
          <button #retry type="button" data-test="listing-retry" class="btn btn-secondary" [attr.aria-disabled]="reading() || null" (click)="again()">Retry</button>
        </div>
      }
      <div role="status">
        @if (listed()?.length === 0) {
          <p data-test="no-scanner">No connected Cloud Foundry endpoint has a scanner</p>
        } @else if (!view() && !failure()) {
          <p class="text-sm text-content-muted">Asking the scanners…</p>
        }
      </div>
      <!-- In the page from the start, so that a screen reader announces the lines when they come. -->
      <div role="alert" [class]="lines().length > 0 ? boxClass : ''">
        @for (line of lines(); track line) {
          <p data-test="coverage-alert">{{ line }}</p>
        }
      </div>
      @if (view()?.outcomes?.length) {
        <app-signal-list class="flex flex-col min-h-96 flex-1" [config]="config()" />
      }
    </div>
  `,
})
export class UnreadPageComponent {
  private readonly host = inject(VULNSCAN_HOST);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly retry = viewChild<ElementRef<HTMLElement>>('retry');

  protected readonly boxClass = 'flex flex-col gap-1 rounded border border-warning-400 bg-warning-50 px-3 py-2 text-sm dark:border-warning-600 dark:bg-warning-900/40';

  private readonly listedRes = resource({ loader: async ({ abortSignal }) => (await this.host.foundations(abortSignal)).served });
  readonly listed = computed(() => (this.listedRes.hasValue() ? this.listedRes.value() : undefined));
  private readonly read = resource({
    params: () => (this.listed()?.length ? this.listed() : undefined),
    loader: ({ params, abortSignal }) => loadUnread(this.host, params, abortSignal),
  });
  readonly view = lastRead(this.read);

  readonly reading = computed(() => this.listedRes.isLoading() || this.read.isLoading());
  readonly failure = computed(() => {
    const listing = this.listedRes.error();
    if (listing && !isAbort(listing)) {
      return `The Cloud Foundry endpoints with a scanner could not be listed: ${listing.message}`;
    }
    const error = this.read.error();
    return error && !isAbort(error) ? `The scanners could not be asked: ${error.message}` : '';
  });

  private readonly failed = computed(() => (this.view()?.outcomes ?? []).filter(o => !o.ok));
  private readonly tooOld = computed(() => (this.view()?.tooOld ?? []).map(({ id, name }) => ({ id, name, line: `${name}: its scanner cannot list these programs yet, it has to be updated` })));
  /** When every CF failed, the list has its own Retry. */
  readonly canRetry = computed(() => !!this.failure() || (this.failed().length > 0 && this.failed().length < this.view()!.outcomes.length));
  /** What the list does not have, one line per CF. */
  readonly lines = computed(() => [
    ...this.failed().map(o => coverageLine(o, 'its programs could not be read')),
    ...this.tooOld().map(cf => cf.line),
    ...(this.view()?.outcomes ?? []).flatMap(o => (o.ok && o.value.total > o.value.droplets.length
      ? [`${o.foundation.name}: the first ${o.value.droplets.length} of ${o.value.total} droplets are listed`] : [])),
  ]);

  private readonly rows = computed(() => (this.view()?.outcomes ?? []).flatMap(o => (o.ok ? o.value.droplets.flatMap(d => rowsOf(o.foundation, d)) : [])));
  private readonly keys = computed(() => new Map(this.rows().map((row, i) => [row, String(i)])));
  private readonly several = computed(() => uniqueFoundations(this.listed() ?? []).length > 1);

  private readonly list = rowList<UnreadRow>({
    rows: this.rows,
    count: computed(() => this.rows().length),
    loading: this.read.isLoading,
    query: this.listed,
    asked: computed(() => this.view()?.outcomes.length ?? 0),
    failed: this.failed,
    reload: () => void this.read.reload(),
  }, {
    key: 'unread-programs',
    defaultSort: { field: 'app', direction: 'asc' },
    columns: [
      {
        header: 'App', key: 'app', sortField: r => r.droplet.app_name, sorts: NAME_SORTS, kind: 'link', render: r => r.droplet.app_name,
        link: r => [this.host.links.app(r.foundation.id, r.droplet.app_guid)], widthHint: '12rem',
      },
      { header: 'Org', key: 'org', sortField: r => r.droplet.org_name, sorts: NAME_SORTS, render: r => r.droplet.org_name, widthHint: '10rem' },
      { header: 'Space', key: 'space', sortField: r => r.droplet.space_name, sorts: NAME_SORTS, render: r => r.droplet.space_name, widthHint: '10rem' },
      { header: 'Cloud Foundry', key: 'cf', sortField: r => r.foundation.name, sorts: NAME_SORTS, render: r => r.foundation.name, widthHint: '10rem' },
      { header: 'Program', key: 'program', sortField: 'program', sorts: NAME_SORTS, render: r => r.program, widthHint: '10rem' },
      { header: 'File', key: 'file', sortField: r => r.file || null, sorts: NAME_SORTS, render: r => r.file, widthHint: '20rem' },
      { header: 'Reason', key: 'reason', sortField: r => r.reason || null, render: r => r.reason, widthHint: '16rem' },
    ],
    getRowKey: r => this.keys().get(r) ?? '',
    itemName: 'program',
    rowName: r => `${r.droplet.app_name}, ${r.program}`,
    emptyMessage: 'No programs that could not be read, in the running droplets of the apps you can see',
    errorMessage: 'The programs could not be read',
    loadingMessage: 'Reading the programs…',
    missing: this.tooOld,
    changed: { emit: () => {} },
    retried: { emit: () => this.heading()?.nativeElement.focus() },
  });
  // One CF needs no column that names it on every row.
  readonly config = computed(() => {
    const list = this.list();
    return { ...list, columns: list.columns.filter(c => c.key !== 'cf' || this.several()) };
  });

  constructor() {
    // Retry goes once it has worked: focus on it moves to the heading
    // instead of being lost (WCAG 2.4.3).
    effect(() => {
      if (!this.canRetry() && document.activeElement === this.retry()?.nativeElement) {
        this.heading()?.nativeElement.focus();
      }
    });
  }

  again(): void {
    if (!this.reading()) {
      (this.listedRes.error() ? this.listedRes : this.read).reload();
    }
  }
}
