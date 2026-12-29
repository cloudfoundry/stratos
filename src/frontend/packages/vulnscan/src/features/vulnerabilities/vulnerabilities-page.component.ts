import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, linkedSignal, resource, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Params, Router, RouterLink } from '@angular/router';
import { PageHeaderComponent } from '@stratosui/core';
import { DropletGroup, Filters, Foundation, SummaryView, VulnscanHost, loadAccess, loadApps, loadCoverage, loadSummary, pagesFor, queriesFor } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { PageSwitchComponent } from '../org-summary/page-switch.component';
import { AboutCountsComponent } from './about-counts.component';
import { ByAppViewComponent } from './by-app-view.component';
import { ByBuildpackViewComponent } from './by-buildpack-view.component';
import { ByCveViewComponent } from './by-cve-view.component';
import { ByPackageViewComponent } from './by-package-view.component';
import { NO_TOTALS, coverageLines, inSentence, isAbort, missingCfs, runtimeLines, silentCfs } from './coverage';
import { VULNSCAN_ENDPOINTS } from './endpoints';
import { ExportMenuComponent } from './export-menu.component';
import { FilterBarComponent } from './filter-bar.component';
import { FIELDS, ViewKind, canonical, filterParams, isNone, namedFoundations, readFilters, readView, sameFilters } from './filters';
import { rememberHidden } from './hidden';
import { lastRead } from './last-read';
import { ListReport, READING_ROWS } from './lists';
import { PAGE_STATISTICS, PageStatistics } from './page-statistics';
import { VULNSCAN_PLACES } from './places';
import { SeverityComponent } from './severity.component';
import { TotalsComponent, affectedTotal, totalsFailed } from './totals.component';

const VIEW_LABELS: Record<ViewKind, string> = { app: 'By app', cve: 'By CVE', package: 'By package', buildpack: 'By buildpack' };

/**
 * The findings of every connected CF a scanner serves, as far as the
 * viewer's CF roles allow, with the filters in the URL query.
 */
@Component({
  selector: 'app-vulnscan-vulnerabilities-page',
  standalone: true,
  imports: [
    RouterLink,
    PageHeaderComponent,
    PageSwitchComponent,
    FilterBarComponent,
    SeverityComponent,
    TotalsComponent,
    AboutCountsComponent,
    ExportMenuComponent,
    ByAppViewComponent,
    ByCveViewComponent,
    ByPackageViewComponent,
    ByBuildpackViewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './vulnerabilities-page.component.html',
  viewProviders: [{ provide: PAGE_STATISTICS, useFactory: () => inject(VulnerabilitiesPageComponent).statistics }],
})
export class VulnerabilitiesPageComponent {
  private readonly host: VulnscanHost = inject(VULNSCAN_HOST);
  private readonly endpoints = inject(VULNSCAN_ENDPOINTS);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });

  private readonly viewButtons = viewChild<ElementRef<HTMLElement>>('viewButtons');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly retry = viewChild<ElementRef<HTMLElement>>('retry');
  private readonly totals = viewChild(TotalsComponent);

  readonly views = (Object.keys(VIEW_LABELS) as ViewKind[]).map(kind => ({ kind, label: VIEW_LABELS[kind] }));

  private readonly listedRes = resource({ loader: ({ abortSignal }) => this.host.foundations(abortSignal) });
  readonly listed = computed(() => (this.listedRes.hasValue() ? this.listedRes.value() : undefined));
  readonly listing = this.listedRes.isLoading;
  /** Why the endpoints could not be listed; it stays while they are listed again. */
  readonly listingFailed = computed(() => {
    const error = this.listedRes.error();
    return error && !isAbort(error) ? error : undefined;
  });
  /** Every endpoint with a scanner; a CF's second endpoints too, which the core folds. */
  readonly served = computed(() => this.listed()?.served ?? []);

  private readonly accessRes = resource({
    params: () => this.listed()?.served,
    loader: ({ params, abortSignal }) => loadAccess(this.host, params, abortSignal),
  });
  private readonly access = computed(() => (this.accessRes.hasValue() ? this.accessRes.value() : undefined));

  // A change of view only is not a change of filters: nothing reloads.
  readonly filters = computed(() => canonical(readFilters(key => this.query().getAll(key)), this.served()), { equal: sameFilters });
  readonly view = computed(() => readView(key => this.query().getAll(key)));

  /** Whether there are summaries of orgs for the viewer. */
  readonly orgSummary = computed(() => pagesFor(this.access() ?? []).orgSummary);

  /** Every CF that answered says the viewer sees no app there. */
  readonly noneVisible = computed(() => {
    const access = this.access();
    return !!access && access.some(o => o.ok) && !pagesFor(access).vulnerabilities;
  });

  readonly ready = computed(() => this.access() !== undefined && this.served().length > 0 && !this.noneVisible());

  // Not narrowed by the filters, so asked once a visit. A CF's count that
  // failed is asked for again with the totals and on a change of filters.
  // The totals and the list do not wait for it; the lines a screen reader
  // hears do.
  private readonly runtimesRes = resource({
    params: () => (this.ready() ? this.served() : undefined),
    loader: ({ params, abortSignal }) => loadCoverage(this.host, params, abortSignal),
  });
  readonly runtimes = computed(() => (this.runtimesRes.hasValue() ? this.runtimesRes.value() : undefined));

  /** What to choose before there is anything to ask the scanners. */
  readonly choose = computed(() => [
    ...FIELDS.filter(({ field }) => isNone(this.filters()[field])).map(({ one }) => `Choose ${one.replace(/^an? /, 'at least one ')}`),
    ...(this.filters().severities.length === 0 ? ['Choose at least one severity'] : []),
    ...(this.filters().droplets.length === 0 ? ['Choose at least one group of droplets'] : []),
  ]);
  readonly asking = computed(() => this.choose().length === 0);
  readonly totalsHidden = rememberHidden('totals');

  private readonly summaryRes = resource({
    params: () => (this.ready() && this.asking() ? { fs: this.served(), f: this.filters() } : undefined),
    loader: ({ params, abortSignal }) => loadSummary(this.host, params.fs, params.f, abortSignal),
  });
  private readonly lastSummary = lastRead(this.summaryRes);
  /**
   * The totals last read, until the next ones are. That nobody was asked
   * for them is not kept: it is untrue once a CF is asked.
   */
  readonly summary = computed(() => {
    const last = this.lastSummary();
    return last?.outcomes.length === 0 && queriesFor(this.filters(), this.served()).length > 0 ? undefined : last;
  });
  readonly summaryReading = this.summaryRes.isLoading;

  private readonly showsStatistics = computed(() => this.query().get('show') === 'statistics');
  // Asked for once statistics is open, and kept while the rows are shown
  // in between: until the filters change.
  private readonly appsAsked = linkedSignal<{ on: boolean; fs: Foundation[]; f: Filters } | undefined, { fs: Foundation[]; f: Filters } | undefined>({
    source: () => (this.ready() && this.asking() ? { on: this.showsStatistics(), fs: this.served(), f: this.filters() } : undefined),
    computation: (now, previous) => {
      const before = previous?.value;
      return now && before?.fs === now.fs && before.f === now.f ? before : now?.on ? { fs: now.fs, f: now.f } : undefined;
    },
  });
  private readonly appsRes = resource({
    params: () => this.appsAsked(),
    loader: ({ params, abortSignal }) => loadApps(this.host, params.fs, params.f, abortSignal),
  });
  readonly statistics: PageStatistics = {
    on: this.showsStatistics,
    choose: on => {
      if (on && this.appsRes.hasValue() && this.appsRes.value().incomplete.length > 0) {
        this.appsRes.reload();
      }
      this.show({ show: on ? 'statistics' : null });
    },
    // Without the totals of any CF, the zeros in it are none.
    summary: computed(() => (this.noTotals() ? undefined : this.summary())),
    summaryReading: this.summaryReading,
    apps: lastRead(this.appsRes),
    appsReading: this.appsRes.isLoading,
  };

  /**
   * The affected droplets of each group, for its box. They do not depend
   * on which boxes are checked, so they stay when none is.
   */
  readonly groupCounts = linkedSignal<{ others: Filters; summary: SummaryView | undefined }, { others: Filters; counts?: Record<DropletGroup, number> }>({
    source: () => ({ others: { ...this.filters(), droplets: [] }, summary: this.noTotals() ? undefined : this.summary() }),
    computation: ({ others, summary }, previous) => {
      if (summary) {
        return { others, counts: summary.affectedDroplets };
      }
      return previous && sameFilters(previous.value.others, others) ? previous.value : { others };
    },
  });

  // What the view shown says of itself. Each view is made afresh, so until
  // it speaks nothing said of the one before it holds.
  private readonly viewShown = computed(() => ({ view: this.view(), asking: this.asking() }));
  readonly list = linkedSignal<unknown, ListReport | undefined>({ source: this.viewShown, computation: () => undefined });
  /** The last list read for the page, of whichever view, until the next one is, or has begun to be. */
  private readonly lastList = linkedSignal<{ asking: boolean; list: ListReport | undefined }, ListReport | undefined>({
    source: () => ({ asking: this.asking(), list: this.list() }),
    computation: ({ asking, list }, previous) => {
      if (!asking) {
        return undefined;
      }
      return list?.state === 'ready' || list?.begun ? list : previous?.value;
    },
  });
  /** What the view by app says of a list that holds the first rows only. */
  readonly maxed = linkedSignal<unknown, string>({ source: this.viewShown, computation: () => '' });

  /** The CFs the filters name that no scanner here answers for; nothing is asked of them. */
  readonly missing = computed(() => (this.listed() ? missingCfs(namedFoundations(this.filters()), this.served(), this.endpoints) : []));

  // The failures of the view shown, and until it has read, those of the last.
  private readonly listFailed = computed(() => {
    // lastList takes note of a list only when it is asked, so it is asked
    // each time. For a list that is read both are the same one; the lines
    // name a CF once.
    const [list, last] = [this.list(), this.lastList()];
    return [...(list?.failed ?? []), ...(last?.failed ?? [])];
  });

  /** The counts per app are read, while they are shown. */
  private readonly counting = computed(() => this.statistics.on() && this.statistics.appsReading());

  /** The totals, the list and the counts per app are read: what there is of them is of the same filters. */
  private readonly settled = computed(() => !this.summaryReading() && this.list()?.state === 'ready' && !this.counting());

  /** What is read anew while its last numbers show. */
  readonly updating = computed(() => {
    if (!this.asking()) {
      return '';
    }
    return this.list()?.state === 'updating' ? 'Updating the list…' : this.counting() && this.statistics.apps() ? 'Updating the counts…' : '';
  });

  /**
   * The CFs that answered neither question. While one of the two is read,
   * its last failure is of the load before, so no CF joins them until
   * both are there.
   */
  private readonly silent = linkedSignal<{ settled: boolean; now: Set<string> }, Set<string>>({
    source: () => ({ settled: this.settled(), now: silentCfs(this.summary()?.outcomes ?? [], this.listFailed()) }),
    computation: ({ settled, now }, previous) => (settled ? now : new Set([...now].filter(cf => previous?.value.has(cf)))),
  });

  // While the count is asked for again its lines stay as they were: the
  // old failure of a CF whose totals line has just gone must not show.
  private readonly runtimeShown = linkedSignal<{ reading: boolean; lines: string[] }, string[]>({
    source: () => {
      // Only without its totals does a CF's line say enough. Access needs no
      // such care: the count is not asked before the page is ready.
      const failed = (this.summary()?.outcomes ?? []).filter(o => !o.ok);
      return { reading: this.runtimesRes.isLoading(), lines: runtimeLines(this.runtimes() ?? [], new Set(failed.map(o => o.foundation.apiUrl))) };
    },
    computation: ({ reading, lines }, previous) => (reading ? previous?.value ?? [] : lines),
  });

  /** Whether there are programs to show that could not be read. */
  readonly hasUnread = computed(() => (this.runtimes() ?? []).some(o => o.ok && o.value.unparsed_runtime_droplets > 0));

  /**
   * One line per CF whose answer is missing, whichever load found it, and
   * per CF not asked. Access is asked once a visit, so its failures count
   * only until the page is ready: from then on the totals and the list
   * ask each CF themselves. Last, what each CF's scanner could not read.
   */
  readonly coverage = computed(() => [
    ...coverageLines(this.summary()?.outcomes ?? [], this.listFailed(), this.ready() ? [] : this.access() ?? [], this.statistics.on() ? this.statistics.apps()?.incomplete ?? [] : [], this.silent()),
    ...this.missing().map(m => m.line),
    ...this.runtimeShown(),
  ]);

  /**
   * Those lines as a screen reader hears them, each once. They can change
   * with each of the two answers, and an alert interrupts and is read as
   * a whole: so until both are there, and so is the count of unread
   * runtimes, it gets no new line, and only loses those that hold no
   * longer, which is not spoken. With nothing to read there is nothing to
   * wait for, but that is known only once access is.
   */
  readonly coverageSaid = linkedSignal<{ settled: boolean; lines: string[] }, string[]>({
    source: () => ({
      settled: (this.access() !== undefined || !!this.accessRes.error())
        && (!this.ready() || (this.runtimes() !== undefined && !this.runtimesRes.isLoading() && (!this.asking() || this.settled()))),
      lines: this.coverage(),
    }),
    computation: ({ settled, lines }, previous) => (settled ? [...new Set(lines)] : (previous?.value ?? []).filter(line => lines.includes(line))),
  });

  /** Why there are no totals; empty when there are some, or none read yet. */
  readonly noTotals = computed(() => {
    const outcomes = this.summary()?.outcomes;
    if (!outcomes || outcomes.some(o => o.ok)) {
      return '';
    }
    if (outcomes.length === 0) {
      return NO_TOTALS.unasked;
    }
    const silent = this.silent();
    return this.lastList()?.unanswered && outcomes.every(o => silent.has(o.foundation.apiUrl)) ? NO_TOTALS.unanswered : NO_TOTALS.unread;
  });

  /** Why there is nothing to export; empty when there is. */
  readonly nothingToExport = computed(() => {
    if (!this.asking()) {
      return 'Nothing to export with these filters';
    }
    // Without the totals alone, the rows of the list can be exported.
    const none = this.noTotals();
    return none && none !== NO_TOTALS.unread ? `Nothing to export: ${inSentence(none)}` : '';
  });

  // No result while anything is read, so that the same one is said again
  // after the next load, and only when the whole of it is there. Until
  // then it speaks only to a person who went to rows not read yet.
  private readonly loaded = computed(() => {
    const summary = this.ready() && this.asking() && this.settled() ? this.summary() : undefined;
    if (!summary) {
      return this.list()?.unread ? READING_ROWS : '';
    }
    const affected = this.noTotals() || affectedTotal(summary, this.missing());
    return this.maxed() ? `${affected}. ${this.maxed()}` : affected;
  });
  /** What the status region says to a screen reader: the result of a load, or how an export goes. The last one counts. */
  readonly said = linkedSignal(() => this.loaded());

  readonly unserved = computed(() => {
    const n = this.listed()?.unserved ?? 0;
    if (n === 0) {
      return '';
    }
    return n === 1 ? '1 connected Cloud Foundry endpoint has no scanner' : `${n} connected Cloud Foundry endpoints have no scanner`;
  });

  // A load given up for newer filters is not a failure. Nothing is said
  // while the endpoints are listed again, so that the same failure is
  // spoken anew.
  readonly loadError = computed(() => {
    const failed = this.listingFailed();
    if (failed) {
      return this.listing() ? '' : `The Cloud Foundry endpoints with a scanner could not be listed: ${failed.message}`;
    }
    const other = this.accessRes.error() ?? this.summaryRes.error();
    return other && !isAbort(other) ? `The scanners could not be asked: ${other.message}` : '';
  });

  constructor() {
    inject(VULNSCAN_PLACES).visit();
    // An org auditor sees no app, and has the page of the orgs instead.
    effect(() => {
      if (this.noneVisible() && this.orgSummary()) {
        void this.router.navigate(['/vulnscan/orgs'], { replaceUrl: true });
      }
    });
    // The last counts per app are kept while the next ones are read, and
    // dropped when nothing is asked. That is noticed only while something
    // looks at them, and the cards do not when the rows are shown.
    effect(() => void this.statistics.apps());
    // Retry goes once the endpoints are listed: focus on it moves to the
    // heading instead of being lost (WCAG 2.4.3). An effect runs before
    // the template, so the button is still there.
    effect(() => {
      if (!this.listingFailed() && document.activeElement === this.retry()?.nativeElement) {
        this.heading()?.nativeElement.focus();
      }
    });
    // The same for the Retry of the totals, with the view shown: where the
    // Retry of its list takes focus too.
    effect(() => {
      if (!totalsFailed(this.summary()) && this.totals()?.retryFocused()) {
        this.focusView();
      }
    });
    // New filters are a new load, so they ask again for a count that
    // failed: else its line stays with no Retry once the totals are read.
    effect(() => {
      this.filters();
      untracked(() => this.askRuntimesAgain());
    });
    // A change of view reads a list afresh, so it is also the time to ask
    // again for totals that are missing.
    effect(() => {
      this.view();
      untracked(() => {
        if (totalsFailed(this.summary())) {
          this.askTotalsAgain();
        }
      });
    });
  }

  listAgain(): void {
    if (!this.listing()) {
      this.listedRes.reload();
    }
  }

  setFilters(f: Filters): void {
    const view = this.view();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { ...filterParams(f), view: view === 'app' ? null : view, show: this.showsStatistics() ? 'statistics' : null },
    });
  }

  setView(view: ViewKind): void {
    this.show({ view: view === 'app' ? null : view });
  }

  private show(queryParams: Params): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  /**
   * The view asks for its list again; the totals go with it. Its Retry
   * button goes while the list is read, so focus moves to the button of
   * the view shown instead of being lost (WCAG 2.4.3).
   */
  askAgain(): void {
    this.askTotalsAgain();
    this.focusView();
  }

  /**
   * Asks for the totals, for the counts per app if there are any, and for
   * a count of unread runtimes that failed. It does nothing for those
   * being read.
   */
  askTotalsAgain(): void {
    this.summaryRes.reload();
    this.appsRes.reload();
    this.askRuntimesAgain();
  }

  /** Asks again for every CF's unread runtimes when the count of one failed. */
  private askRuntimesAgain(): void {
    if (this.runtimes()?.some(o => !o.ok)) {
      this.runtimesRes.reload();
    }
  }

  private focusView(): void {
    this.viewButtons()?.nativeElement.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }
}
