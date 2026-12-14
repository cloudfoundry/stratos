import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  OnDestroy,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  ConfirmationDialogConfig,
  ConfirmationDialogService,
  endpointNameCompare,
  EndpointsSignalService,
  InfoCardComponent,
} from '@stratosui/core';
import writeXlsxFile from 'write-excel-file/browser';

import { StServiceInstance } from '../../services/endpoint-data/stratos-types';
import { EndpointDataRegistry } from '../../services/endpoint-data/endpoint-data.registry';
import { EndpointDataService } from '../../services/endpoint-data/endpoint-data.service';
import { DetailDiffCardComponent } from './detail-diff-card.component';
import { buildDetailExport, DetailExport, serviceInstancesTruncated } from './detail-export';
import { buildDetailWorkbook } from './detail-export-xlsx';
import { computeSessionShape } from './session-shape';
import { ShapeCompareCardComponent } from './shape-compare-card.component';
import { ShapeDistCardComponent } from './shape-dist-card.component';
import { ShapeDeadWeightListComponent } from './shape-dead-weight-list.component';
import { ShapeLeaderboardComponent } from './shape-leaderboard.component';
import { ShapeQuotaTableComponent } from './shape-quota-table.component';
import { AgnosticExport, BindingRatios, buildBindingRatios, buildRouteComposition, exportMarkdown } from './shape-export';
import { buildShapeWorkbook } from './shape-export-xlsx';
import {
  MeasuredBindings,
  MeasuredEcosystem,
  MeasuredEnvironment,
  MeasuredLifecycle,
  MeasuredQuotas,
  MeasuredRoles,
  MeasuredRoutes,
  MeasuredTotals,
  MeasuredUserKinds,
  ShapeMeasureService,
  TOTALS_PROBES,
} from './shape-measure.service';
import { buildQuotaComposition, OrgMemoryRow, orgMemoryRows, orgsByUtilisation, QuotaComposition } from './shape-quotas';
import { buildLifecycleComposition, buildpackBoard, stackStragglers } from './shape-lifecycle';
import { RouteBoards, routeBoards } from './shape-routes';
import { buildServiceDistributions, ServiceBoards, serviceBoards, ServiceDistributions } from './shape-services';
import { DeadRow, DeadWeight, deadWeight } from './shape-dead-weight';
import { DEFAULT_SHOW_TOP, Leaderboards, rankBoards, RankedRow, SHOW_TOP_OPTIONS } from './shape-rank';
import { Distribution } from './shape-stats';
import { DrainStamp, sectionExportPayload, ShapeSection } from './shape-section';
import { buildTimings, ExportTimings, MeasuredTimings } from './shape-timings';
import { ShapeTimingBarsComponent } from './shape-timing-bars.component';
import { ShapeShareBarComponent, SharePart } from './shape-share-bar.component';

export type { ShapeSection } from './shape-section';

export interface ConcentrationTile {
  headline: string | null;
  detail: string;
  /** Who holds the largest share; present only where named views are shown. */
  holder?: { name: string; link: string[] };
}

/** Human age of a drain timestamp; the ambiguity note in one place. */
export const ageLabel = (date: Date | null, now: Date): string => {
  if (!date) {
    return 'not loaded';
  }
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
};

// For a sheet over about 160 kB the writer starts a blob: worker, which the
// console's Content Security Policy refuses, and the download fails.
const XLSX_OPTIONS = { worker: false };

/**
 * Diagnostics sub-page: the foundation's shape (GH #5702) computed from data
 * this session has already loaded — the page itself issues no CF requests.
 * One section per connected CF endpoint, read through that endpoint's own
 * connection, so CF authorization scopes what each viewer sees.
 */
@Component({
  selector: 'app-foundation-shape-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DecimalPipe,
    DetailDiffCardComponent,
    InfoCardComponent,
    RouterLink,
    ShapeCompareCardComponent,
    ShapeDeadWeightListComponent,
    ShapeDistCardComponent,
    ShapeLeaderboardComponent,
    ShapeQuotaTableComponent,
    ShapeShareBarComponent,
    ShapeTimingBarsComponent,
  ],
  templateUrl: './foundation-shape-page.component.html',
})
export class FoundationShapePageComponent implements OnDestroy {
  private readonly endpointsSignal = inject(EndpointsSignalService);
  private readonly registry = inject(EndpointDataRegistry);
  private readonly confirmation = inject(ConfirmationDialogService);
  readonly measure = inject(ShapeMeasureService);

  readonly cfEndpoints = computed(() => {
    const cfs = this.endpointsSignal.connectedEndpoints().filter(ep => ep.cnsi_type === 'cf' && !!ep.guid);
    const compare = endpointNameCompare(cfs.map(ep => ep.name));
    return cfs.sort((a, b) => compare(a.name, b.name));
  });

  private readonly acquired = signal<ReadonlyMap<string, EndpointDataService>>(new Map());

  constructor() {
    // Acquire lazily as endpoints connect (covers late hydration); acquire()
    // also enqueues the endpoint's load, so visiting this page warms the
    // same cache every other CF page reads.
    effect(() => {
      const endpoints = this.cfEndpoints();
      untracked(() => {
        const next = new Map(this.acquired());
        let changed = false;
        for (const ep of endpoints) {
          const guid = ep.guid;
          if (guid && !next.has(guid)) {
            next.set(guid, this.registry.acquire(guid));
            changed = true;
          }
        }
        if (changed) {
          this.acquired.set(next);
        }
      });
    });
  }

  ngOnDestroy(): void {
    for (const guid of this.acquired().keys()) {
      this.registry.release(guid);
    }
  }

  readonly sections = computed<ShapeSection[]>(() => {
    const byGuid = this.acquired();
    return this.cfEndpoints()
      .map(ep => {
        const svc = ep.guid ? byGuid.get(ep.guid) : undefined;
        if (!svc) {
          return null;
        }
        const spacesLoaded = svc.spacesLastFetched() !== null;
        return {
          guid: ep.guid as string,
          name: ep.name ?? (ep.guid as string),
          shape: computeSessionShape(svc.orgs(), svc.spaces(), svc.apps()),
          totals: {
            orgs: svc.orgCount(),
            spaces: spacesLoaded ? svc.spaces().length : null,
            apps: svc.appCount(),
            routes: svc.routeCount(),
            serviceInstances: svc.serviceInstancesCount(),
            serviceOfferings: svc.serviceOfferingsCount(),
            servicePlans: svc.servicePlansCount(),
            serviceBrokers: svc.serviceBrokersCount(),
          },
          drains: {
            orgs: { fetchedAt: svc.orgsLastFetched(), stale: svc.orgsStale() },
            spaces: { fetchedAt: svc.spacesLastFetched(), stale: svc.spacesStale() },
            apps: { fetchedAt: svc.appsLastFetched(), stale: svc.appsStale() },
          },
          drainDurationsMs: svc.drainDurationsMs(),
          loading: svc.isLoadingDetails(),
          hasDrains:
            svc.orgsLastFetched() !== null || svc.spacesLastFetched() !== null || svc.appsLastFetched() !== null,
          countsLoaded: svc.lastFetched() !== null,
          servicesCountsLoaded: svc.servicesCountsLastFetched() !== null,
          admin: !!ep.user?.admin,
        };
      })
      .filter((section): section is ShapeSection => section !== null);
  });

  /**
   * Named views (leaderboards) follow the rule the named export already
   * uses: CF admin on that endpoint, and a drain to rank. Computed per
   * section from the same registry signals the shape reads.
   */
  private readonly boards = computed(() => {
    const byGuid = new Map<string, Leaderboards>();
    for (const section of this.sections()) {
      const svc = this.acquired().get(section.guid);
      if (svc && section.admin && section.hasDrains) {
        byGuid.set(section.guid, rankBoards(section.guid, svc.orgs(), svc.spaces(), svc.apps()));
      }
    }
    return byGuid;
  });

  boardsFor(section: ShapeSection): Leaderboards | null {
    return this.boards().get(section.guid) ?? null;
  }

  /**
   * Dead-weight lists, same access rule as the leaderboards. Each input is
   * passed only once its drain has run, so an unloaded list reads as "not
   * loaded" rather than "None".
   */
  private readonly dead = computed(() => {
    const byGuid = new Map<string, DeadWeight>();
    for (const section of this.sections()) {
      const svc = this.acquired().get(section.guid);
      if (svc && section.admin && section.hasDrains) {
        byGuid.set(
          section.guid,
          deadWeight({
            cfGuid: section.guid,
            orgs: svc.orgs(),
            ...(section.drains.spaces.fetchedAt !== null && { spaces: svc.spaces() }),
            ...(section.drains.apps.fetchedAt !== null && { apps: svc.apps() }),
            ...(this.measure.roles().get(section.guid) && { users: this.measure.roles().get(section.guid)?.users }),
            ...(svc.servicesDetailsLastFetched() !== null && { serviceInstances: svc.serviceInstances() }),
            ...(this.measure.ecosystem().get(section.guid) && {
              buildpacksDefined: this.measure.ecosystem().get(section.guid)?.buildpacksDefined,
            }),
            ...(this.measure.lifecycle().get(section.guid) && { lifecycle: this.measure.lifecycle().get(section.guid)?.apps }),
            ...(this.measure.quotas().get(section.guid) && { orgQuotas: this.measure.quotas().get(section.guid)?.orgQuotas }),
          })
        );
      }
    }
    return byGuid;
  });

  /** The service-instance load is page-capped: spaces with instances may be missing from the list. */
  serviceInstancesIncomplete(section: ShapeSection): boolean {
    const svc = this.acquired().get(section.guid);
    return !!svc && svc.servicesDetailsLastFetched() !== null &&
      serviceInstancesTruncated(svc.serviceInstances().length, section.totals.serviceInstances);
  }

  /** The service instances when their load ran and covers every counted instance; else undefined. */
  completeServiceInstances(section: ShapeSection): StServiceInstance[] | undefined {
    const svc = this.acquired().get(section.guid);
    if (!svc || svc.servicesDetailsLastFetched() === null || this.serviceInstancesIncomplete(section)) {
      return undefined;
    }
    return svc.serviceInstances();
  }

  readonly quotaCompositionFn = (section: ShapeSection): Partial<QuotaComposition> | undefined =>
    this.quotaComposition(section);

  readonly serviceInstancesFn = (section: ShapeSection): StServiceInstance[] | undefined =>
    this.completeServiceInstances(section);

  /** Instances per consumed offering and plan: the anonymous distributions, shown when the export would carry them. */
  serviceViews(section: ShapeSection): ServiceDistributions | null {
    const instances = this.completeServiceInstances(section);
    return instances ? buildServiceDistributions(instances) : null;
  }

  /** Named offering and plan lists, CF admin only; shown on a partial instance load with the leaderboards' incomplete note. */
  serviceBoardsFor(section: ShapeSection): ServiceBoards | null {
    const svc = this.acquired().get(section.guid);
    return svc && section.admin && svc.servicesDetailsLastFetched() !== null
      ? serviceBoards(section.guid, svc.serviceInstances())
      : null;
  }

  deadWeightFor(section: ShapeSection): DeadWeight | null {
    return this.dead().get(section.guid) ?? null;
  }

  /** Rows per named list, one control for the page; null is "All". */
  readonly showTop = signal<number | null>(DEFAULT_SHOW_TOP);
  readonly showTopOptions = SHOW_TOP_OPTIONS.map(depth => ({
    value: depth === null ? 'all' : String(depth),
    label: depth === null ? 'All' : String(depth),
  }));
  readonly anyNamedViews = computed(() => this.boards().size > 0);

  setShowTop(value: string): void {
    this.showTop.set(value === 'all' ? null : Number(value));
  }

  age(stamp: DrainStamp): string {
    return ageLabel(stamp.fetchedAt, new Date());
  }

  /** Per-endpoint collapse; untouched sections default open only when the page has a single endpoint. */
  private readonly collapsedOverrides = signal<ReadonlyMap<string, boolean>>(new Map());

  isCollapsed(guid: string): boolean {
    return this.collapsedOverrides().get(guid) ?? this.sections().length > 1;
  }

  toggleCollapsed(guid: string): void {
    const next = new Map(this.collapsedOverrides());
    next.set(guid, !this.isCollapsed(guid));
    this.collapsedOverrides.set(next);
  }

  /** Compact bar stats from already-loaded data: apps count + started share; nulls render as nothing. */
  barStats(section: ShapeSection): { apps: number | null; started: string | null } {
    const apps = section.countsLoaded ? section.totals.apps : null;
    const states = section.shape.composition.app_state;
    const total = Object.values(states).reduce((acc, value) => acc + value, 0);
    const started =
      section.drains.apps.fetchedAt !== null && total > 0
        ? `${(((states['STARTED'] ?? 0) / total) * 100).toFixed(1)}% started`
        : null;
    return { apps, started };
  }

  scrollToCompare(): void {
    document.getElementById('shape-compare-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** Occupied vs empty spaces, from the apps-per-space zero count. */
  occupancy(section: ShapeSection): SharePart[] | null {
    const d = section.shape.distributions.apps_per_space;
    if (!d) {
      return null;
    }
    return [
      { label: 'occupied', value: d.n - d.zeros },
      { label: 'empty', value: d.zeros },
    ];
  }

  /** One part per state actually present — nothing gets lumped into a guess. */
  appStateParts(section: ShapeSection): SharePart[] | null {
    const states = section.shape.composition.app_state;
    const known = ['STARTED', 'STOPPED'];
    const ordered = [
      ...known.filter(state => state in states),
      ...Object.keys(states).filter(state => !known.includes(state)).sort(),
    ];
    const parts = ordered.map(state => ({ label: state, value: states[state] }));
    return parts.length ? parts : null;
  }

  /** Apps with none, one or several routes; all three parts shown so a missing bucket reads as zero. */
  appRouteParts(section: ShapeSection): SharePart[] | null {
    const tally = section.shape.composition.apps_by_route_count;
    if (!('0' in tally)) {
      return null;
    }
    return [
      { label: 'no routes', value: tally['0'] },
      { label: 'one route', value: tally['1'] },
      { label: 'two or more', value: tally['2+'] },
    ];
  }

  stackChips(section: ShapeSection): { label: string; count: number }[] {
    return Object.entries(section.shape.composition.stacks_pinned_by_apps)
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => ({ label, count }));
  }

  ageOf(date: Date): string {
    return ageLabel(date, new Date());
  }

  /** Totals strip rows; null renders as a dash — a count that never loaded is not 0. */
  totalsRows(section: ShapeSection): { label: string; value: number | null }[] {
    const counted = (value: number): number | null => (section.countsLoaded ? value : null);
    const serviceCounted = (value: number): number | null => (section.servicesCountsLoaded ? value : null);
    return [
      { label: 'orgs', value: counted(section.totals.orgs) },
      { label: 'spaces', value: section.totals.spaces },
      { label: 'apps', value: counted(section.totals.apps) },
      { label: 'routes', value: counted(section.totals.routes) },
      { label: 'service instances', value: serviceCounted(section.totals.serviceInstances) },
      { label: 'offerings', value: serviceCounted(section.totals.serviceOfferings) },
      { label: 'plans', value: serviceCounted(section.totals.servicePlans) },
      { label: 'brokers', value: serviceCounted(section.totals.serviceBrokers) },
    ];
  }

  /** The anonymous projection (#5703) of everything this section has measured. */
  exportPayload(section: ShapeSection): AgnosticExport {
    return sectionExportPayload(section, this.measuredTotals(section), this.measuredEcosystem(section), {
      bindings: this.measuredBindings(section),
      environment: this.measuredEnvironment(section),
      timings: this.measuredTimings(section),
      operations: this.measure.operations().get(section.guid),
      routes: this.measuredRoutes(section),
      lifecycle: this.measuredLifecycle(section),
      quotas: this.quotaComposition(section),
      serviceInstances: this.completeServiceInstances(section),
    });
  }

  /**
   * The named projection (#5702) of the same drains. Null when the orgs drain
   * has not run — there is no tree to export yet, and an empty one would read
   * as a foundation with no orgs.
   */
  detailPayload(section: ShapeSection): DetailExport | null {
    const svc = this.acquired().get(section.guid);
    if (!svc || section.drains.orgs.fetchedAt === null) {
      return null;
    }
    const roles = this.measuredRoles(section);
    const servicesFetchedAt = svc.servicesDetailsLastFetched();
    return buildDetailExport({
      endpoint: { guid: section.guid, name: section.name },
      entities: {
        orgs: svc.orgs(),
        ...(section.drains.spaces.fetchedAt !== null && { spaces: svc.spaces() }),
        ...(section.drains.apps.fetchedAt !== null && { apps: svc.apps() }),
        ...(roles && { users: roles.users }),
        ...(servicesFetchedAt !== null && {
          serviceInstances: svc.serviceInstances(),
          bindings: svc.serviceCredentialBindings(),
        }),
      },
      sessionTotals: section.totals,
      drains: {
        counts: section.countsLoaded,
        servicesCounts: section.servicesCountsLoaded,
        orgs: true,
        spaces: section.drains.spaces.fetchedAt !== null,
        apps: section.drains.apps.fetchedAt !== null,
      },
      drainStamps: {
        orgs: section.drains.orgs.fetchedAt,
        spaces: section.drains.spaces.fetchedAt,
        apps: section.drains.apps.fetchedAt,
        services: servicesFetchedAt,
      },
      collectedAt: new Date(),
      measuredTotals: this.measuredTotals(section),
      measuredBindings: this.measuredBindings(section),
      measuredEnvironment: this.measuredEnvironment(section),
      measuredTimings: this.measuredTimings(section),
      operationsMs: this.operationsFor(section),
      measuredRoutes: this.measuredRoutes(section),
      measuredLifecycle: this.measuredLifecycle(section),
      measuredQuotas: this.measuredQuotas(section),
      measuredUserKinds: this.measuredUserKinds(section),
      buildpacksDefined: this.measuredEcosystem(section)?.buildpacksDefined,
      rolesFetchedAt: roles?.fetchedAt,
    });
  }

  canExportDetail(section: ShapeSection): boolean {
    return section.drains.orgs.fetchedAt !== null;
  }

  /** The named-diff card builds live sides on demand through the page's registry access. */
  readonly detailPayloadFn = (section: ShapeSection): DetailExport | null => this.detailPayload(section);

  // <endpoint>-foundational-shape-<mode>-<date>: the name says which endpoint
  // the file came from and, unambiguously, whether it names resources.
  private exportFileName(section: ShapeSection, mode: 'anonymous' | 'detail', extension: 'json' | 'xlsx'): string {
    const endpoint = section.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `${endpoint}-foundational-shape-${mode}-${new Date().toISOString().slice(0, 10)}.${extension}`;
  }

  private downloadFile(name: string, payload: string): void {
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  downloadJson(section: ShapeSection): void {
    this.downloadFile(
      this.exportFileName(section, 'anonymous', 'json'),
      JSON.stringify(this.exportPayload(section), null, 2)
    );
  }

  /**
   * Named export: the double-check the #5702 maintainer comment asks for.
   * The dialog says what leaves the browser, because the file cannot be
   * un-shared once it has. One gate for both file forms — the spreadsheet
   * names exactly what the JSON names.
   */
  private confirmDetailExport(section: ShapeSection, download: (payload: DetailExport) => void): void {
    const payload = this.detailPayload(section);
    if (!payload) {
      return;
    }
    const scope = [
      `${payload.organizations.length} orgs`,
      payload.organizations.some(o => o.spaces) ? 'their spaces' : null,
      payload.organizations.some(o => o.spaces?.some(s => s.apps)) ? 'apps' : null,
      payload.drains['roles'] ? 'user role grants' : null,
    ].filter(Boolean).join(', ');
    this.confirmation.open(
      new ConfirmationDialogConfig(
        'Export named foundation data',
        `This file names ${scope} on ${section.name}, with their GUIDs. Anyone you send it to sees them. ` +
          'The anonymous export carries the same shape without the names.',
        'Download named data',
        true
      ),
      () => download(payload)
    );
  }

  downloadDetailJson(section: ShapeSection): void {
    this.confirmDetailExport(section, payload =>
      this.downloadFile(this.exportFileName(section, 'detail', 'json'), JSON.stringify(payload, null, 2))
    );
  }

  downloadDetailXlsx(section: ShapeSection): void {
    this.confirmDetailExport(section, payload => {
      const sheets = buildDetailWorkbook(payload).map(({ name, rows }) => ({ sheet: name, data: rows }));
      void writeXlsxFile(sheets, XLSX_OPTIONS).toFile(this.exportFileName(section, 'detail', 'xlsx'));
    });
  }

  downloadXlsx(section: ShapeSection): void {
    const sheets = buildShapeWorkbook(this.exportPayload(section))
      .map(({ name, rows }) => ({ sheet: name, data: rows }));
    void writeXlsxFile(sheets, XLSX_OPTIONS).toFile(this.exportFileName(section, 'anonymous', 'xlsx'));
  }

  copyMarkdown(section: ShapeSection): void {
    void navigator.clipboard.writeText(exportMarkdown(this.exportPayload(section)));
  }

  measuredTotals(section: ShapeSection): MeasuredTotals | undefined {
    return this.measure.totals().get(section.guid);
  }

  measuredEcosystem(section: ShapeSection): MeasuredEcosystem | undefined {
    return this.measure.ecosystem().get(section.guid);
  }

  measuredRoles(section: ShapeSection): MeasuredRoles | undefined {
    return this.measure.roles().get(section.guid);
  }

  measuredBindings(section: ShapeSection): MeasuredBindings | undefined {
    return this.measure.bindings().get(section.guid);
  }

  measuredEnvironment(section: ShapeSection): MeasuredEnvironment | undefined {
    return this.measure.environment().get(section.guid);
  }

  measuredTimings(section: ShapeSection): MeasuredTimings | undefined {
    return this.measure.timings().get(section.guid);
  }

  /** The shared drains' durations plus this page's own measurements', latest run each. */
  operationsFor(section: ShapeSection): Record<string, number> {
    return { ...section.drainDurationsMs, ...this.measure.operations().get(section.guid) };
  }

  /** The export projection of the timings, which the bars and the operation line render. */
  timingsFor(section: ShapeSection): ExportTimings | undefined {
    return buildTimings(this.measuredTimings(section), this.operationsFor(section));
  }

  /** `orgs_drain` -> `orgs drain 1,234 ms`, in the order recorded. */
  operationLines(timings: ExportTimings): string[] {
    return Object.entries(timings.operations_ms ?? {}).map(
      ([name, ms]) => `${name.replace(/_/g, ' ')} ${ms.toLocaleString('en-US')} ms`
    );
  }

  measuredRoutes(section: ShapeSection): MeasuredRoutes | undefined {
    return this.measure.routes().get(section.guid);
  }

  measuredLifecycle(section: ShapeSection): MeasuredLifecycle | undefined {
    return this.measure.lifecycle().get(section.guid);
  }

  measuredQuotas(section: ShapeSection): MeasuredQuotas | undefined {
    return this.measure.quotas().get(section.guid);
  }

  measuredUserKinds(section: ShapeSection): MeasuredUserKinds | undefined {
    return this.measure.userKinds().get(section.guid);
  }

  /**
   * The anonymous quota tallies. Utilisation needs the orgs and apps drains;
   * without them only the definition counts are given, never a zero.
   */
  quotaComposition(section: ShapeSection): Partial<QuotaComposition> | undefined {
    const svc = this.acquired().get(section.guid);
    const measured = this.measuredQuotas(section);
    if (!svc || !measured) {
      return undefined;
    }
    const drained = section.drains.orgs.fetchedAt !== null && section.drains.apps.fetchedAt !== null;
    return buildQuotaComposition(svc.orgs(), drained ? svc.apps() : undefined, measured.orgQuotas, measured.spaceQuotas);
  }

  /** The anonymous quota views as the export carries them: limited vs unlimited as share-bar parts, and the definition counts. */
  quotaViews(section: ShapeSection): { limit: SharePart[] | null; utilisation: Distribution | null; definitions: string } | null {
    const c = this.quotaComposition(section);
    if (!c?.quota_definitions) {
      return null;
    }
    const d = c.quota_definitions;
    return {
      limit: c.orgs_by_memory_limit
        ? [
            { label: 'limited', value: c.orgs_by_memory_limit.limited },
            { label: 'unlimited', value: c.orgs_by_memory_limit.unlimited },
          ]
        : null,
      utilisation: c.org_memory_utilisation_pct ?? null,
      definitions:
        `${d.org_quotas_in_use} of ${d.org_quotas_defined} org quotas in use, ` +
        `${d.space_quotas_in_use} of ${d.space_quotas_defined} space quotas in use`,
    };
  }

  /** Named: orgs by memory used against their limit, CF admin only, once quotas and the apps drain are in. */
  quotaTableFor(section: ShapeSection): OrgMemoryRow[] | null {
    const svc = this.acquired().get(section.guid);
    const measured = this.measuredQuotas(section);
    return svc && measured && section.admin && section.drains.apps.fetchedAt !== null
      ? orgsByUtilisation(orgMemoryRows(section.guid, svc.orgs(), svc.apps(), measured.orgQuotas))
      : null;
  }

  /** Why the untouched-quota list may be wrong: it can only judge service instances once they are loaded. */
  untouchedQuotasNote(section: ShapeSection): string | null {
    const svc = this.acquired().get(section.guid);
    if (!svc || svc.servicesDetailsLastFetched() === null) {
      return 'Memory only: service instances are not loaded, so an org that holds only service instances can appear here.';
    }
    return this.serviceInstancesIncomplete(section)
      ? 'Service instances are incomplete (page-capped), so an org with instances may appear here.'
      : null;
  }

  /** User kinds as named counts, from the CF API alone. */
  userKindParts(measured: MeasuredUserKinds): { label: string; count: number }[] {
    return [
      { label: 'individual', count: measured.kinds.individual },
      { label: 'client credentials', count: measured.kinds.client_credentials },
      { label: 'system', count: measured.kinds.system },
      { label: 'unknown', count: measured.kinds.unknown },
    ];
  }

  /**
   * The anonymous lifecycle views, built exactly as the export builds them:
   * the lifecycle type split and pinned vs detected as share-bar parts, and
   * apps per buildpack (custom buildpacks folded into one entry).
   */
  lifecycleViews(section: ShapeSection, measured: MeasuredLifecycle): {
    types: SharePart[];
    selection: SharePart[];
    buildpacks: { label: string; count: number }[];
  } {
    const c = buildLifecycleComposition(measured.apps, this.measuredEcosystem(section)?.buildpacksDefined);
    return {
      types: Object.entries(c.lifecycle_by_type).map(([label, value]) => ({ label, value })),
      selection: [
        { label: 'pinned', value: c.buildpack_selection.pinned },
        { label: 'detected', value: c.buildpack_selection.detected },
      ],
      buildpacks: Object.entries(c.buildpacks_used_by_apps)
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    };
  }

  /** Named buildpack list, CF admin only (it names custom buildpacks). */
  buildpackBoardFor(section: ShapeSection): RankedRow[] | null {
    const measured = this.measuredLifecycle(section);
    return measured && section.admin ? buildpackBoard(section.guid, measured.apps) : null;
  }

  /** Apps per stack as share-bar parts, largest first: the migration picture. */
  stackParts(section: ShapeSection): SharePart[] | null {
    const parts = this.stackChips(section).map(chip => ({ label: chip.label, value: chip.count }));
    return parts.length > 1 ? parts : null;
  }

  /**
   * Apps still on a stack other than the default, named, CF admin only. The
   * default is the stack the foundation flags, so this needs the stacks
   * definition: null (not an empty list) until it is measured.
   */
  stackStragglersFor(section: ShapeSection): DeadRow[] | null {
    const svc = this.acquired().get(section.guid);
    const defaultStack = this.measuredEcosystem(section)?.defaultStack;
    return svc && section.admin && section.drains.apps.fetchedAt !== null && defaultStack
      ? stackStragglers(section.guid, svc.apps(), defaultStack)
      : null;
  }

  /** The anonymous route views: routes per domain, and the two tallies as share-bar parts. */
  routeViews(measured: MeasuredRoutes): { perDomain: Distribution | null; scope: SharePart[]; destinations: SharePart[] } {
    const { distributions, composition } = buildRouteComposition(measured);
    const tally = composition.routes_by_destination_count;
    return {
      perDomain: distributions.routes_per_domain,
      scope: [
        { label: 'shared', value: composition.domains_by_scope['shared'] },
        { label: 'private', value: composition.domains_by_scope['private'] },
      ],
      destinations: [
        { label: 'no destination', value: tally['0'] },
        { label: 'one destination', value: tally['1'] },
        { label: 'two or more', value: tally['2+'] },
      ],
    };
  }

  /** Named route lists follow the leaderboards' rule: CF admin on that endpoint only. */
  routeBoardsFor(section: ShapeSection): RouteBoards | null {
    const measured = this.measuredRoutes(section);
    return measured && section.admin ? routeBoards(section.guid, measured) : null;
  }

  /** The two binding ratios as the export would carry them (padded with the unbound). */
  bindingRatios(section: ShapeSection, measured: MeasuredBindings): BindingRatios {
    return buildBindingRatios(
      section.totals,
      { counts: section.countsLoaded, servicesCounts: section.servicesCountsLoaded },
      measured
    );
  }

  measuring(section: ShapeSection, block: 'totals' | 'ecosystem' | 'roles' | 'bindings' | 'environment' | 'timings' | 'routes' | 'lifecycle' | 'quotas' | 'userKinds'): boolean {
    return this.measure.inFlight().has(`${section.guid}:${block}`);
  }

  /** How many users hold at least one grant — the roles block's one on-page number. */
  rolesSummary(measured: MeasuredRoles): string {
    const granted = measured.users.filter(u => u.orgRoles.length || u.spaceRoles.length).length;
    return `${measured.users.length} users, ${granted} with a role grant`;
  }

  measuredTotalsRows(measured: MeasuredTotals): { label: string; count: number | null }[] {
    return TOTALS_PROBES.map(probe => ({ label: probe.label, count: measured.counts[probe.key] ?? null }));
  }

  /** Defined stacks annotated with whether any session app pins them. */
  stackDefinedChips(section: ShapeSection, measured: MeasuredEcosystem): { label: string; unused: boolean }[] {
    const pinned = section.shape.composition.stacks_pinned_by_apps;
    return measured.stacksDefined.map(name => ({ label: name, unused: !(name in pinned) }));
  }

  /** Defined buildpacks deduped to name × multiplicity (one entry per stack build). */
  buildpackDefinedChips(measured: MeasuredEcosystem): { label: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const name of measured.buildpacksDefined) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].map(([label, count]) => ({ label, count }));
  }

  /**
   * Always all three tiles — a missing one shows as such instead of vanishing.
   * For a CF admin each tile also names the holder and links to its page.
   */
  concentrationTiles(section: ShapeSection): ConcentrationTile[] {
    const shares = section.shape.distributions.top_share;
    const boards = this.boardsFor(section);
    const tile = (
      share: { largest_holds: number; fraction: number } | null,
      story: (holds: number) => string,
      emptyStory: string,
      holder?: RankedRow
    ): ConcentrationTile =>
      share
        ? {
            headline: `${(share.fraction * 100).toFixed(1)}%`,
            detail: story(share.largest_holds),
            ...(holder && { holder: { name: holder.name, link: holder.link } }),
          }
        : { headline: null, detail: `${emptyStory} — no data` };
    return [
      tile(shares.apps_in_largest_space, holds => `of all apps sit in one space (${holds} apps)`, 'apps in one space', boards?.spacesByApps[0]),
      tile(shares.apps_in_largest_org, holds => `of all apps sit in one org (${holds} apps)`, 'apps in one org', boards?.orgsByApps[0]),
      tile(shares.spaces_in_largest_org, holds => `of all spaces sit in one org (${holds} spaces)`, 'spaces in one org', boards?.orgsBySpaces[0]),
    ];
  }
}
