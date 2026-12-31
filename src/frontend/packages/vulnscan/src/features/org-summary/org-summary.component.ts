import { formatDate } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, LOCALE_ID, computed, inject, input, linkedSignal, output, resource, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SignalListColumn, SignalListComponent, closeOnLeave } from '@stratosui/core';
import {
  EVERY, Filters, Foundation, OrgRow, OrgVuln, Severity, loadOrgs, orgTotals, severityRank, uniqueFoundations, vulnsOf,
} from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { CardsComponent } from '../vulnerabilities/cards.component';
import { coverageLine, isAbort, missingCfs, unreadLine } from '../vulnerabilities/coverage';
import { VULNSCAN_ENDPOINTS } from '../vulnerabilities/endpoints';
import { FilterBarComponent } from '../vulnerabilities/filter-bar.component';
import { Field, canonical, chosen, isEvery, isNone, namedFoundations, sameFilters } from '../vulnerabilities/filters';
import { rememberHidden } from '../vulnerabilities/hidden';
import { lastRead } from '../vulnerabilities/last-read';
import { ListRows, NAME_SORTS, RowListConfig, rowList, severityCountsKey, severityPill, titleColumns } from '../vulnerabilities/lists';
import { VULNSCAN_PLACES, VulnscanPlaces } from '../vulnerabilities/places';
import { SeverityComponent } from '../vulnerabilities/severity.component';
import { orgStatistics } from './org-statistics';
import { OrgViewKind, Shown } from './shown';
import { affectedOf, appsNow, appsOf, orgsLine, shortened, vulnsBySeverity, vulnsLine, withoutLine } from './wording';

const VIEWS: readonly { kind: OrgViewKind; label: string }[] = [{ kind: 'org', label: 'By org' }, { kind: 'cve', label: 'By CVE' }];

/** The most orgs a row for a vulnerability names. */
const ORGS_NAMED = 3;

/**
 * The orgs the viewer may have a summary of, and the vulnerabilities in
 * them, each opening the other. One answer of each scanner has both, so
 * only another CF, severity or group of droplets asks again. It takes what
 * to show and gives what the person chooses, and does not know the page
 * it is on.
 */
@Component({
  selector: 'app-vulnscan-org-summary',
  standalone: true,
  imports: [RouterLink, SignalListComponent, CardsComponent, FilterBarComponent, SeverityComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 min-h-0 flex-col gap-4 text-content-text' },
  templateUrl: './org-summary.component.html',
  // The field for orgs offers those with a summary, not every org Stratos knows.
  viewProviders: [{ provide: VULNSCAN_PLACES, useFactory: () => inject(OrgSummaryComponent).places }],
})
export class OrgSummaryComponent {
  /** Every endpoint with a scanner, a CF's second endpoints included. */
  readonly foundations = input.required<Foundation[]>();
  readonly shown = input.required<Shown>();
  readonly shownChange = output<Shown>();

  private readonly host = inject(VULNSCAN_HOST);
  private readonly endpoints = inject(VULNSCAN_ENDPOINTS);
  private readonly locale = inject(LOCALE_ID);
  private readonly viewButtons = viewChild<ElementRef<HTMLElement>>('viewButtons');
  private readonly aboutButton = viewChild<ElementRef<HTMLElement>>('aboutButton');

  readonly views = VIEWS;
  readonly fields: readonly Field[] = ['foundations', 'orgs'];
  readonly filters = computed(() => canonical(this.shown().filters, this.foundations()), { equal: sameFilters });
  readonly aboutOpen = signal(false);
  readonly totalsHidden = rememberHidden('totals');

  /** What to choose before there is anything to show. */
  readonly choose = computed(() => {
    const f = this.filters();
    return [
      ...(isNone(f.foundations) ? ['Choose at least one Cloud Foundry'] : []),
      ...(isNone(f.orgs) ? ['Choose at least one org'] : []),
      ...(f.severities.length === 0 ? ['Choose at least one severity'] : []),
      ...(f.droplets.length === 0 ? ['Choose at least one group of droplets'] : []),
    ];
  });

  // Without the filter for orgs: a change of it asks nothing.
  private readonly query = computed<Filters>(() => ({ ...this.filters(), orgs: EVERY }), { equal: sameFilters });
  private readonly read = resource({
    params: () => (this.query().severities.length > 0 && this.query().droplets.length > 0 ? { fs: this.foundations(), f: this.query() } : undefined),
    loader: ({ params, abortSignal }) => loadOrgs(this.host, params.fs, params.f, abortSignal),
  });
  readonly loading = this.read.isLoading;
  readonly answer = lastRead(this.read);
  readonly loadError = computed(() => {
    const error = this.read.error();
    return error && !isAbort(error) ? `The scanners could not be asked: ${error.message}` : '';
  });

  /** The CFs the filters name that no scanner here answers for; nothing is asked of them. */
  readonly missing = computed(() => missingCfs(namedFoundations(this.filters()), this.foundations(), this.endpoints));
  private readonly failed = computed(() => (this.answer()?.outcomes ?? []).filter(o => !o.ok));
  readonly answered = computed(() => (this.answer()?.outcomes ?? []).some(o => o.ok));

  /** Per CF, the droplets with a program that could not be read: over all the orgs, whichever the filter leaves. */
  private readonly unread = computed(() => (this.answer()?.outcomes ?? []).flatMap(o => {
    const orgs = o.ok ? o.value.orgs : [];
    // A scanner from before it counted them does not say.
    const said = orgs.every(org => org.unparsed_runtime_droplets !== undefined);
    const having = orgs.filter(org => org.unparsed_runtime_droplets > 0);
    const droplets = having.reduce((n, org) => n + org.unparsed_runtime_droplets, 0);
    // The scanner points to the apps of an org only for someone who may see them.
    return said && droplets === 0 ? [] : [{ name: o.foundation.name, said, droplets, listed: having.some(org => !!org.cve_app_refs) }];
  }));

  /** One line per CF whose orgs are missing, or are not as they should be. */
  readonly coverage = computed(() => [
    ...this.failed().map(o => coverageLine(o, 'its org summaries could not be read')),
    ...(this.answer()?.tooOld ?? []).map(f => `${f.name}: its scanner does not have org summaries yet, it has to be updated`),
    ...this.missing().map(m => m.line),
    ...this.unread().map(({ name, said, droplets }) => (said
      ? unreadLine(`${name}, all orgs`, droplets, this.onlyRunning() ? 'running droplet' : 'droplet')
      : `${name}: its scanner does not say whether there are programs that could not be read, it has to be updated`)),
  ]);
  private readonly onlyRunning = computed(() => this.query().droplets.every(group => group === 'running'));
  /** The words of the way to these programs, where the viewer can see any. Only those in running droplets are listed. */
  readonly showPrograms = computed(() => {
    if (!this.query().droplets.includes('running') || !this.unread().some(u => u.listed)) {
      return '';
    }
    return this.onlyRunning() ? 'Show the programs' : 'Show the programs in running droplets';
  });
  /** Those lines as a screen reader hears them: once a load, when all of it is there. */
  readonly coverageSaid = linkedSignal<{ loading: boolean; lines: string[] }, string[]>({
    source: () => ({ loading: this.loading(), lines: this.coverage() }),
    computation: ({ loading, lines }, previous) => (loading ? previous?.value ?? [] : lines),
  });

  /** The orgs the filters leave. */
  private readonly orgs = computed(() => {
    const all = this.answer()?.orgs ?? [];
    const places = all.map(o => ({ foundation: o.foundation.id, value: o.org_guid }));
    const left = new Set(chosen(this.filters().orgs, places));
    return all.filter((_, i) => left.has(places[i]));
  });
  private readonly vulns = computed(() => vulnsOf(this.orgs(), this.answer()?.vulns ?? []));
  /** The orgs known to have no vulnerability; none while the person chooses among the orgs. */
  private readonly without = computed(() => new Set(
    isEvery(this.filters().orgs) ? this.orgs().filter(o => o.checked && o.unscanned === 0 && o.unread === 0 && o.vulns.length === 0) : [],
  ));
  private readonly orgsShown = computed(() => {
    const { vuln, everyOrg } = this.shown();
    return this.orgs().filter(o => (vuln ? o.vulns.includes(vuln) : everyOrg || !this.without().has(o)));
  });

  /** Which orgs the list is about, when it is not simply all of them, and the button to change that. */
  readonly orgsNote = computed(() => {
    const { view, vuln, everyOrg, statistics } = this.shown();
    if (statistics || !this.answered()) {
      return undefined;
    }
    const all = { button: 'Show all orgs', click: () => this.showEveryOrg() };
    if (vuln) {
      return { text: `Only the orgs with ${vuln}`, ...all };
    }
    const { but, values } = this.filters().orgs;
    if (!but && values.length === 1 && this.orgs().length === 1) {
      return { text: `Only org ${this.orgs()[0].org_name}`, ...all };
    }
    const without = this.without().size;
    return view === 'org' && without > 0
      ? { text: withoutLine(without, everyOrg), button: everyOrg ? 'Hide those orgs' : 'Show all orgs', click: () => this.change({ everyOrg: !everyOrg }) }
      : undefined;
  });

  private readonly totals = computed(() => orgTotals(this.orgs(), this.vulns()));
  readonly orgsLine = computed(() => orgsLine(this.totals()));
  readonly vulnsLine = computed(() => vulnsLine(this.totals()));

  /** How old the numbers of each CF are: the apps are as of its last whole check. A warning when there is none, or not the newest. */
  readonly ages = computed(() => {
    const outcomes = this.answer()?.outcomes ?? [];
    return outcomes.flatMap(({ foundation, ...o }) => {
      if (!o.ok) {
        return [];
      }
      const name = outcomes.length > 1 ? `${foundation.name}: ` : '';
      const { as_of, last_pass_ok, results_from, results_to } = o.value;
      const apps = !as_of ? 'apps not checked yet' : `apps as of ${this.time(as_of)}${last_pass_ok ? '' : ', as the check after that did not finish'}`;
      const results = results_from && results_to ? `; scan results from ${this.time(results_from)} to ${this.time(results_to)}` : '';
      const line = `${name}${apps}${results}`;
      return [{ line: name ? line : line.charAt(0).toUpperCase() + line.slice(1), warns: !as_of || !last_pass_ok }];
    });
  });

  readonly said = computed(() => (this.loading() || this.choose().length > 0 || !this.answered() ? '' : `${this.orgsLine()}. ${this.vulnsLine()}`));

  readonly places: VulnscanPlaces = {
    orgs: cf => (this.answer()?.orgs ?? []).filter(o => o.foundation.id === cf).map(o => ({ guid: o.org_guid, name: o.org_name })),
    spaces: () => [],
    apps: () => [],
    loading: () => !this.answer() && this.loading(),
    visit: () => {},
  };

  /** The cards are not those of columns, so there is no choice of columns beside them. */
  private withStatistics<T>({ columnState, totalFilteredResults }: RowListConfig<T>): Pick<RowListConfig<T>, 'statistics' | 'columnState' | 'totalFilteredResults'> {
    return this.shown().statistics
      // A list without rows says that it is empty; the cards are there while there are orgs.
      ? { statistics: this.statistics, columnState: undefined, totalFilteredResults: this.orgCount }
      : { statistics: this.statistics, columnState, totalFilteredResults };
  }
  private readonly orgCount = computed(() => this.orgs().length);

  private readonly quiet = { emit: () => {} };
  private readonly retried = { emit: () => this.focusView() };
  private readonly several = computed(() => uniqueFoundations(this.foundations()).length > 1);

  private readonly orgList = rowList(this.rowsOf(this.orgsShown), {
    key: 'org-summary-orgs',
    defaultSort: { field: 'severity', direction: 'desc', then: [{ field: 'org', direction: 'asc' }] },
    columns: [
      { header: 'Org', key: 'org', sortField: 'org_name', sorts: NAME_SORTS, render: o => o.org_name, open: o => this.openOrg(o), widthHint: '12rem' },
      { header: 'Cloud Foundry', key: 'cf', sortField: o => o.foundation.name, sorts: NAME_SORTS, render: o => o.foundation.name, widthHint: '10rem' },
      { header: 'By severity', key: 'severity', sortField: o => severityCountsKey(o.bySeverity as Record<string, number>), render: vulnsBySeverity, widthHint: '15rem' },
      { header: 'Vulnerabilities', key: 'vulns', align: 'numeric', sortField: o => o.vulns.length, render: o => String(o.vulns.length), widthHint: '8rem' },
      { header: 'With a fix', key: 'fixable', align: 'numeric', sortField: 'fixable', render: o => String(o.fixable), widthHint: '6rem' },
      { header: 'Apps affected', key: 'apps', align: 'numeric', sortField: o => o.apps.affected, render: o => affectedOf(o.apps), widthHint: '7rem' },
      { header: 'Instances affected', key: 'instances', align: 'numeric', sortField: o => o.instances.set.affected, render: o => affectedOf(o.instances.set), widthHint: '8rem' },
      { header: 'Running instances affected', key: 'running', align: 'numeric', sortField: o => o.instances.running.affected, render: o => affectedOf(o.instances.running), widthHint: '9rem' },
      { header: 'Apps now', key: 'now', sortField: o => appsNow(o), render: o => appsNow(o), widthHint: '16rem' },
    ],
    getRowKey: o => JSON.stringify([o.foundation.id, o.org_guid]),
    itemName: 'org',
    emptyMessage: 'No orgs for these filters',
    loadingMessage: 'Reading the org summaries…',
    missing: this.missing,
    changed: this.quiet,
    retried: this.retried,
  });

  // Of every org's, not of those the choice of orgs leaves.
  private readonly titles = titleColumns(computed(() => this.answer()?.vulns ?? []));
  private readonly vulnList = rowList(this.rowsOf(this.vulns), {
    key: 'org-summary-cves',
    defaultSort: { field: 'severity', direction: 'desc', then: [{ field: 'vuln', direction: 'asc' }] },
    columns: computed<SignalListColumn<OrgVuln>[]>(() => [
      { header: 'Vulnerability', key: 'vuln', sortField: 'vuln_id', render: v => v.vuln_id, copyValue: v => v.vuln_id, widthHint: '15rem' },
      ...this.titles(),
      { header: 'Severity', key: 'severity', sortField: v => severityRank(v.severity), kind: 'pill', render: v => v.severity, pillColor: v => severityPill(v.severity), widthHint: '8rem' },
      { header: 'Fix', key: 'fix', sortField: v => (v.fix_available ? 'available' : 'none known'), render: v => (v.fix_available ? 'available' : 'none known'), widthHint: '8rem' },
      { header: 'Orgs', key: 'orgs', sortField: v => v.orgNames.length, render: v => shortened(v.orgNames, ORGS_NAMED), open: v => this.openVuln(v), widthHint: '16rem' },
      { header: 'Apps', key: 'apps', sortField: v => v.apps ?? null, render: appsOf, widthHint: '16rem' },
    ]),
    getRowKey: v => v.vuln_id,
    itemName: 'vulnerability',
    emptyMessage: 'No vulnerabilities found for these filters',
    loadingMessage: 'Reading the org summaries…',
    missing: this.missing,
    changed: this.quiet,
    retried: this.retried,
  });

  readonly cards = computed(() => orgStatistics({
    orgs: this.orgs(), vulns: this.vulns(), foundations: this.foundations(), view: this.shown().view,
    partial: this.failed().length + this.missing().length + (this.answer()?.tooOld.length ?? 0) > 0,
  }));
  private readonly statistics = {
    on: computed(() => this.shown().statistics),
    choose: (statistics: boolean) => this.change({ statistics }),
  };
  // One CF needs no column that names it on every row.
  readonly orgConfig = computed(() => {
    const list = this.orgList();
    return { ...list, columns: list.columns.filter(c => c.key !== 'cf' || this.several()), ...this.withStatistics(list) };
  });
  // A scanner from before it counted the apps of a vulnerability has nothing for that column.
  readonly countsApps = computed(() => {
    const answers = (this.answer()?.outcomes ?? []).flatMap(o => (o.ok ? [o.value] : []));
    return answers.length === 0 || answers.some(a => !!a.named_apps);
  });
  readonly vulnConfig = computed(() => {
    const list = this.vulnList();
    return { ...list, columns: list.columns.filter(c => c.key !== 'apps' || this.countsApps()), ...this.withStatistics(list) };
  });

  constructor() {
    closeOnLeave(this.aboutOpen, () => this.aboutButton()!.nativeElement.parentElement!, () => this.aboutButton()!.nativeElement);
  }

  setFilters(filters: Filters): void {
    this.change({ filters });
  }

  setSeverities(severities: Severity[]): void {
    this.setFilters({ ...this.filters(), severities });
  }

  setView(view: OrgViewKind): void {
    this.change({ view, vuln: '' });
  }

  /** No longer one org, or those with one vulnerability: the button can go, so focus moves to that of the view. */
  private showEveryOrg(): void {
    this.change({ filters: { ...this.filters(), orgs: EVERY }, vuln: '', everyOrg: this.shown().view === 'org' });
    this.focusView();
  }

  // What was clicked goes with its table, so focus moves to the button of
  // the view that comes instead of being lost (WCAG 2.4.3).
  private openOrg(o: OrgRow): void {
    const orgs = { but: false, values: [{ foundation: o.foundation.id, value: o.org_guid }] };
    this.change({ filters: { ...this.filters(), orgs }, view: 'cve', vuln: '', statistics: false });
    this.focusView('cve');
  }

  // The names are of all the orgs, so all of them show.
  private openVuln(v: OrgVuln): void {
    this.change({ filters: { ...this.filters(), orgs: EVERY }, view: 'org', vuln: v.vuln_id, statistics: false });
    this.focusView('org');
  }

  private change(change: Partial<Shown>): void {
    this.shownChange.emit({ ...this.shown(), filters: this.filters(), ...change });
  }

  private focusView(view = this.shown().view): void {
    this.viewButtons()?.nativeElement.querySelector<HTMLElement>(`[data-test="view-${view}"]`)?.focus();
  }

  private rowsOf<T>(rows: () => T[]): ListRows<T> {
    const signalOf = computed(rows);
    return {
      rows: signalOf,
      count: computed(() => signalOf().length),
      loading: this.loading,
      query: signalOf,
      asked: computed(() => this.answer()?.outcomes.length ?? 0),
      failed: this.failed,
      outdated: this.loading,
      reload: () => void this.read.reload(),
    };
  }

  private time(at: string): string {
    return formatDate(at, 'medium', this.locale);
  }
}
