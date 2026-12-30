import { HttpClient } from '@angular/common/http';
import { signal, Signal } from '@angular/core';
import { defer, EMPTY, firstValueFrom, merge, MonoTypeOperatorFunction, Observable, of } from 'rxjs';
import { catchError, finalize, map, shareReplay, switchMap, tap, timeout } from 'rxjs/operators';
import { cascadeFor, CascadeKey, EntityKind } from '../data-sources/cascade-registry';
import { StratosDiagnostics } from '../diagnostics/stratos-diagnostics.service';
import { drainCfPages } from './drain-pages';
import { EndpointDataShim } from './endpoint-data.shim';
import {
  StApp,
  StEndpointData,
  StError,
  StOrg,
  StServiceBroker,
  StServiceCredentialBinding,
  StServiceInstance,
  StServiceOffering,
  StServicePlan,
  StSpace,
} from './stratos-types';
import { extractHttpErrorMessage } from '@stratosui/store';

// Matches the per_page of the backend's ?return=recent apps call.
const RECENT_APPS_COUNT = 10;

// Mirrors the backend's ?return=recent: newest updatedAt first, capped.
function newestApps(apps: StApp[]): StApp[] {
  const updated = (a: StApp) => Date.parse(a.updatedAt) || 0;
  return [...apps].sort((a, b) => updated(b) - updated(a)).slice(0, RECENT_APPS_COUNT);
}

export class EndpointDataService {
  // Counts + recent apps populated by load() (home card fast path).
  private readonly _orgCount = signal<number>(0);
  private readonly _appCount = signal<number>(0);
  private readonly _recentApps = signal<StApp[]>([]);
  private readonly _routeCount = signal<number>(0);

  // Full lists populated by loadDetails() for detail views / NGRX populate.
  private readonly _orgs = signal<StOrg[]>([]);
  private readonly _apps = signal<StApp[]>([]);
  private readonly _spaces = signal<StSpace[]>([]);

  private readonly _isLoading = signal<boolean>(false);
  private readonly _isLoadingDetails = signal<boolean>(false);
  private readonly _errors = signal<StError[]>([]);
  private readonly _lastFetched = signal<Date | null>(null);
  private readonly _detailsLastFetched = signal<Date | null>(null);

  // Per-domain freshness + load state. Independent of _detailsLastFetched
  // so each split loader (loadOrgs / loadApps / loadSpaces) gets its own
  // cache + in-flight guard. loadDetails() is now an orchestrator that
  // merges the three; cache key for the orchestrator is the union (all
  // three populated). This lets a single-domain consumer (e.g. cf-orgs
  // list page) hit only the orgs drain instead of pulling apps + spaces
  // it never reads.
  private readonly _drainDurationsMs = signal<Record<string, number>>({});
  private readonly _orgsLastFetched = signal<Date | null>(null);
  private readonly _appsLastFetched = signal<Date | null>(null);
  private readonly _spacesLastFetched = signal<Date | null>(null);
  private readonly _isLoadingOrgs = signal<boolean>(false);
  private readonly _isLoadingApps = signal<boolean>(false);
  private readonly _isLoadingSpaces = signal<boolean>(false);

  // Services-domain entities (signal+V3 slice). Counts populated by
  // loadServicesCounts() (home-card fast path); full lists populated by
  // per-entity load methods added per handler rework. List signals remain
  // empty until their handler is reworked end-to-end. Bindings are app-
  // scoped on the wire so no CNSI-level binding count is computed here —
  // bindings counts derive from the loaded list filtered per app.
  private readonly _serviceInstancesCount = signal<number>(0);
  private readonly _serviceOfferingsCount = signal<number>(0);
  private readonly _servicePlansCount = signal<number>(0);
  private readonly _serviceBrokersCount = signal<number>(0);

  private readonly _serviceInstances = signal<StServiceInstance[]>([]);
  private readonly _serviceOfferings = signal<StServiceOffering[]>([]);
  private readonly _servicePlans = signal<StServicePlan[]>([]);
  private readonly _serviceBrokers = signal<StServiceBroker[]>([]);
  private readonly _serviceCredentialBindings = signal<StServiceCredentialBinding[]>([]);

  private readonly _isLoadingServicesCounts = signal<boolean>(false);
  private readonly _servicesCountsLastFetched = signal<Date | null>(null);
  private readonly _isLoadingServicesDetails = signal<boolean>(false);
  // "A full four-list loadServicesDetails() completed." Set only by that
  // method — the per-bundle setters below stamp their own slice instead.
  private readonly _servicesDetailsLastFetched = signal<Date | null>(null);
  // Per-bundle freshness. loadServicesDetails() fills both; the write-back
  // setters fill one each. Split because a single shared stamp let a write
  // of one bundle advertise the OTHER as a hot cache that had never been
  // fetched — an empty array is indistinguishable from "no results", so
  // consumers pre-seeded from it and skipped their own fetch (#5755).
  private readonly _serviceInstancesFetchedAt = signal<Date | null>(null);
  private readonly _serviceOfferingsFetchedAt = signal<Date | null>(null);

  // Staleness flags per entity slice. Flipped true by applyCascade(key)
  // after a related mutation; cleared back to false on a successful
  // refresh of that slice. loadX() and loadDetails() treat stale === true
  // the same as "not cached" — next read triggers a refetch. Components
  // that want a visible spinner during the refetch can read the public
  // xStale Signal exposed below.
  private readonly _orgsStale = signal<boolean>(false);
  private readonly _appsStale = signal<boolean>(false);
  private readonly _spacesStale = signal<boolean>(false);
  // Routes have no full-list signal here (only _routeCount, populated by
  // load()'s home-card fast path). The stale flag busts that count's
  // warm-cache short-circuit so a delete that cascades to routes forces the
  // count to refetch. This is the slice the legacy cascade-registry never
  // marked — the gap the relation-graph invalidation closes.
  private readonly _routesStale = signal<boolean>(false);
  private readonly _serviceInstancesStale = signal<boolean>(false);
  private readonly _serviceOfferingsStale = signal<boolean>(false);
  private readonly _servicePlansStale = signal<boolean>(false);
  private readonly _serviceBrokersStale = signal<boolean>(false);
  private readonly _serviceCredentialBindingsStale = signal<boolean>(false);

  readonly orgs: Signal<StOrg[]> = this._orgs.asReadonly();
  readonly apps: Signal<StApp[]> = this._apps.asReadonly();
  readonly recentApps: Signal<StApp[]> = this._recentApps.asReadonly();
  readonly spaces: Signal<StSpace[]> = this._spaces.asReadonly();
  readonly orgCount: Signal<number> = this._orgCount.asReadonly();
  readonly appCount: Signal<number> = this._appCount.asReadonly();
  readonly routeCount: Signal<number> = this._routeCount.asReadonly();
  readonly isLoading: Signal<boolean> = this._isLoading.asReadonly();
  readonly isLoadingDetails: Signal<boolean> = this._isLoadingDetails.asReadonly();
  readonly errors: Signal<StError[]> = this._errors.asReadonly();
  readonly lastFetched: Signal<Date | null> = this._lastFetched.asReadonly();
  readonly detailsLastFetched: Signal<Date | null> = this._detailsLastFetched.asReadonly();
  /** Operation → ms of the latest completed drain (`orgs_drain`, ...); a failed drain leaves no figure. */
  readonly drainDurationsMs: Signal<Record<string, number>> = this._drainDurationsMs.asReadonly();
  readonly orgsLastFetched: Signal<Date | null> = this._orgsLastFetched.asReadonly();
  readonly appsLastFetched: Signal<Date | null> = this._appsLastFetched.asReadonly();
  readonly spacesLastFetched: Signal<Date | null> = this._spacesLastFetched.asReadonly();
  readonly isLoadingOrgs: Signal<boolean> = this._isLoadingOrgs.asReadonly();
  readonly isLoadingApps: Signal<boolean> = this._isLoadingApps.asReadonly();
  readonly isLoadingSpaces: Signal<boolean> = this._isLoadingSpaces.asReadonly();

  readonly serviceInstances: Signal<StServiceInstance[]> = this._serviceInstances.asReadonly();
  readonly serviceOfferings: Signal<StServiceOffering[]> = this._serviceOfferings.asReadonly();
  readonly servicePlans: Signal<StServicePlan[]> = this._servicePlans.asReadonly();
  readonly serviceBrokers: Signal<StServiceBroker[]> = this._serviceBrokers.asReadonly();
  readonly serviceCredentialBindings: Signal<StServiceCredentialBinding[]> = this._serviceCredentialBindings.asReadonly();
  readonly serviceInstancesCount: Signal<number> = this._serviceInstancesCount.asReadonly();
  readonly serviceOfferingsCount: Signal<number> = this._serviceOfferingsCount.asReadonly();
  readonly servicePlansCount: Signal<number> = this._servicePlansCount.asReadonly();
  readonly serviceBrokersCount: Signal<number> = this._serviceBrokersCount.asReadonly();
  readonly isLoadingServicesCounts: Signal<boolean> = this._isLoadingServicesCounts.asReadonly();
  readonly servicesCountsLastFetched: Signal<Date | null> = this._servicesCountsLastFetched.asReadonly();
  readonly isLoadingServicesDetails: Signal<boolean> = this._isLoadingServicesDetails.asReadonly();
  readonly servicesDetailsLastFetched: Signal<Date | null> = this._servicesDetailsLastFetched.asReadonly();

  readonly orgsStale: Signal<boolean> = this._orgsStale.asReadonly();
  readonly appsStale: Signal<boolean> = this._appsStale.asReadonly();
  readonly spacesStale: Signal<boolean> = this._spacesStale.asReadonly();
  readonly routesStale: Signal<boolean> = this._routesStale.asReadonly();
  readonly serviceInstancesStale: Signal<boolean> = this._serviceInstancesStale.asReadonly();
  readonly serviceOfferingsStale: Signal<boolean> = this._serviceOfferingsStale.asReadonly();
  readonly servicePlansStale: Signal<boolean> = this._servicePlansStale.asReadonly();
  readonly serviceBrokersStale: Signal<boolean> = this._serviceBrokersStale.asReadonly();
  readonly serviceCredentialBindingsStale: Signal<boolean> = this._serviceCredentialBindingsStale.asReadonly();

  // True once the first load() has settled, whether it succeeded or failed.
  // lastFetched is only stamped on success, so it can't say "settled" for a
  // consumer that must stop waiting after a failure.
  private readonly _loaded = signal(false);
  readonly loaded: Signal<boolean> = this._loaded.asReadonly();

  // In-flight dedup. Concurrent callers before the first HTTP completes share
  // the same Observable instead of each firing their own fan-out — without
  // this, multiple subscribers (org-list + endpoint summary + recents) each
  // start fresh requests; teardown of the first subscriber aborts its in-
  // flight requests (ERR_ABORTED), leaving only the last to complete.
  private _inFlightLoad: Observable<void> | null = null;
  private _inFlightLoadDetails: Observable<void> | null = null;
  private _inFlightLoadOrgs: Observable<void> | null = null;
  private _inFlightOrgCounts: Observable<void> | null = null;
  private _inFlightLoadApps: Observable<void> | null = null;
  private _inFlightLoadSpaces: Observable<void> | null = null;

  constructor(
    private readonly http: HttpClient,
    private readonly shim: EndpointDataShim,
    readonly guid: string,
    private readonly diagnostics?: StratosDiagnostics,
  ) {}

  // load() populates counts + the 10 most-recent apps via fast per_page=1/10
  // backend calls. It does not load the full orgs/apps/spaces arrays;
  // detail views call loadDetails() (or a loadX()) for those.
  load(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'load' });
    // Warm-cache short-circuit: signals already populated, no network needed.
    // Without this, every consumer that calls load() fires the full HTTP
    // fan-out — measured as ~3-15s per endpoint on adepttech. A stale routes
    // flag (set when a delete cascades to routes) busts the short-circuit so
    // the route count refetches.
    if (!this._routesStale() && this._lastFetched() !== null && this._recentApps().length > 0) {
      this.diagnostics?.emitCounter('cache-hit', { service: 'EndpointDataService', method: 'load' });
      return of(undefined);
    }
    if (this._inFlightLoad) {
      this.diagnostics?.emitCounter('in-flight-hit', { service: 'EndpointDataService', method: 'load' });
      return this._inFlightLoad;
    }
    this.diagnostics?.emitCounter('cache-miss', { service: 'EndpointDataService', method: 'load' });
    this._isLoading.set(true);
    this._errors.set([]);

    // Freshness stamps only on full success: a failed sub-request must not
    // stamp _lastFetched, or the warm-cache short-circuit serves the broken
    // counts until something else busts the cache.
    let anyFailed = false;
    this._inFlightLoad = merge(
      this.http.get<{ resources: StOrg[]; totalResults: number }>(`/pp/v1/cf/orgs/${this.guid}?return=counts`).pipe(
        tap(resp => this._orgCount.set(resp.totalResults)),
        catchError(err => { this.addError('orgs', err); anyFailed = true; return EMPTY; }),
      ),
      this.http.get<{ resources: StApp[]; totalResults: number }>(`/pp/v1/cf/apps/${this.guid}?return=recent`).pipe(
        tap(resp => {
          // Backend echoes cnsiGuid on every StApp; no client-side stamp.
          this._recentApps.set(resp.resources);
          this._appCount.set(resp.totalResults);
        }),
        catchError(err => { this.addError('apps', err); anyFailed = true; return EMPTY; }),
      ),
      // ?return=counts hits the backend per_page=1 fast path — without it
      // we fall through to the full route list + ListDestinations path,
      // which delays the home-card route count behind the apps fetch.
      this.http.get<{ totalResults: number }>(`/pp/v1/cf/routes/${this.guid}?return=counts`).pipe(
        tap(resp => {
          this._routeCount.set(resp.totalResults);
          // Route count has just been refetched — clear the cascade stale flag.
          this._routesStale.set(false);
        }),
        catchError(err => { this.addError('routes', err); anyFailed = true; return EMPTY; }),
      ),
    ).pipe(
      timeout(60_000),
      map(() => undefined),
      // A timeout (or any merged-stream error) is a failure too — it must
      // not stamp the cache either.
      tap({ error: () => { anyFailed = true; } }),
      finalize(() => {
        this._isLoading.set(false);
        if (!anyFailed) {
          this._lastFetched.set(new Date());
        }
        // Shim write-through is intentionally NOT called here. Counts + recent
        // apps populate service signals for the home card directly; the NGRX
        // pagination store only needs the full lists, which loadDetails()
        // dispatches via shim.write() in its own finalize().
        this._loaded.set(true);
        this._inFlightLoad = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this._inFlightLoad;
  }

  // loadDetails() is the orchestrator over the three per-domain loaders.
  // Most consumers should call this — same shape as before, populates
  // orgs+apps+spaces together. Pages that bind only one domain (e.g. the
  // cf-orgs list, the cf-spaces list) can call the matching split loader
  // (loadOrgs / loadApps / loadSpaces) directly to skip the other two
  // drains they never read.
  //
  // Per-domain drains share their own in-flight + cache guards (see
  // loadOrgs etc.) so a consumer calling loadDetails after loadOrgs
  // has already populated orgs picks up the cached value and only
  // fires the apps + spaces drains.
  loadDetails(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'loadDetails' });
    // Warm-cache gate keys off the three per-domain stamps (each set only on
    // a successful drain), NOT the orchestrator's own _detailsLastFetched —
    // otherwise a partial failure (orgs ok, apps drain failed) would cache-hit
    // here forever and the failed domain would never refetch.
    const anyStale = this._orgsStale() || this._appsStale() || this._spacesStale();
    const allFetched = this._orgsLastFetched() !== null && this._appsLastFetched() !== null && this._spacesLastFetched() !== null;
    if (!anyStale && allFetched && this._orgs().length > 0) {
      this.diagnostics?.emitCounter('cache-hit', { service: 'EndpointDataService', method: 'loadDetails' });
      return of(undefined);
    }
    if (this._inFlightLoadDetails) {
      this.diagnostics?.emitCounter('in-flight-hit', { service: 'EndpointDataService', method: 'loadDetails' });
      return this._inFlightLoadDetails;
    }
    this.diagnostics?.emitCounter('cache-miss', { service: 'EndpointDataService', method: 'loadDetails' });
    this._isLoadingDetails.set(true);

    this._inFlightLoadDetails = merge(
      this.loadOrgs(),
      this.loadApps(),
      this.loadSpaces(),
    ).pipe(
      timeout(120_000),
      finalize(() => {
        this._isLoadingDetails.set(false);
        this._detailsLastFetched.set(new Date());
        this.shim.write(this.guid, this.currentData());
        this._inFlightLoadDetails = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    ) as Observable<void>;
    return this._inFlightLoadDetails;
  }

  /** Times a drain from subscription to its successful result, for the foundation shape report. */
  private timedDrain<T>(kind: 'orgs' | 'spaces' | 'apps'): MonoTypeOperatorFunction<T> {
    return source =>
      defer(() => {
        const started = performance.now();
        return source.pipe(
          tap(() => this._drainDurationsMs.update(all => ({ ...all, [`${kind}_drain`]: performance.now() - started })))
        );
      });
  }

  // loadOrgs() drains /pp/v1/cf/orgs/{guid} (paginated, page-1 inline +
  // pages 2..N parallel via drainCfPages). Independent cache + in-flight
  // guard so consumers that only read orgs() don't pay the cost of the
  // apps + spaces drains. 500 per page; see drain-pages.ts for the
  // pagination + transient-retry strategy.
  loadOrgs(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'loadOrgs' });
    if (!this._orgsStale() && this._orgsLastFetched() !== null && this._orgs().length > 0) {
      this.diagnostics?.emitCounter('cache-hit', { service: 'EndpointDataService', method: 'loadOrgs' });
      return of(undefined);
    }
    if (this._inFlightLoadOrgs) {
      this.diagnostics?.emitCounter('in-flight-hit', { service: 'EndpointDataService', method: 'loadOrgs' });
      return this._inFlightLoadOrgs;
    }
    this.diagnostics?.emitCounter('cache-miss', { service: 'EndpointDataService', method: 'loadOrgs' });
    this._isLoadingOrgs.set(true);
    this._inFlightLoadOrgs = drainCfPages<StOrg>(this.http, `/pp/v1/cf/orgs/${this.guid}`, 'enrich=none').pipe(
      this.timedDrain('orgs'),
      // Freshness stamp + stale-clear live on the success path, not in
      // finalize — a failed drain must leave the cache cold and the stale
      // flag set so the next read retries instead of serving the failure.
      tap(resp => {
        this._orgs.set(resp.resources);
        this._orgCount.set(resp.totalResults);
        this._orgsLastFetched.set(new Date());
        this._orgsStale.set(false);
        this.clearErrors('orgs-full');
      }),
      map(() => undefined as void),
      catchError(err => { this.addError('orgs-full', err); return of(undefined as void); }),
      finalize(() => {
        this._isLoadingOrgs.set(false);
        this._inFlightLoadOrgs = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this._inFlightLoadOrgs;
  }

  /**
   * Adds the space and app counts to the orgs, for the pages that show them.
   * loadOrgs() leaves them out: the backend reads every app to count them,
   * and whoever needs the names only would wait for that. The counts go onto
   * the orgs that are there when they arrive, so an org deleted meanwhile
   * stays away.
   */
  loadOrgCounts(): Observable<void> {
    this._inFlightOrgCounts ??= this.loadOrgs().pipe(
      switchMap(() => this._orgs().every(org => org.appsCount !== undefined)
        ? of(undefined as void)
        : drainCfPages<StOrg>(this.http, `/pp/v1/cf/orgs/${this.guid}`).pipe(
          map(resp => {
            const counted = new Map(resp.resources.map(org => [org.guid, org]));
            this._orgs.update(orgs => orgs.map(org => {
              const { spacesCount, appsCount } = counted.get(org.guid) ?? org;
              return { ...org, spacesCount, appsCount };
            }));
          }),
          catchError(err => { this.addError('orgs-full', err); return of(undefined as void); }),
        )),
      finalize(() => { this._inFlightOrgCounts = null; }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this._inFlightOrgCounts;
  }

  // loadApps() — see loadOrgs(). Drains /pp/v1/cf/apps/{guid}.
  loadApps(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'loadApps' });
    if (!this._appsStale() && this._appsLastFetched() !== null && this._apps().length > 0) {
      this.diagnostics?.emitCounter('cache-hit', { service: 'EndpointDataService', method: 'loadApps' });
      return of(undefined);
    }
    if (this._inFlightLoadApps) {
      this.diagnostics?.emitCounter('in-flight-hit', { service: 'EndpointDataService', method: 'loadApps' });
      return this._inFlightLoadApps;
    }
    this.diagnostics?.emitCounter('cache-miss', { service: 'EndpointDataService', method: 'loadApps' });
    this._isLoadingApps.set(true);
    this._inFlightLoadApps = drainCfPages<StApp>(this.http, `/pp/v1/cf/apps/${this.guid}`).pipe(
      this.timedDrain('apps'),
      // Stamp on success only — see loadOrgs.
      tap(resp => {
        this._apps.set(resp.resources);
        // The full list is newer than the recent list load() fetched.
        this._recentApps.set(newestApps(resp.resources));
        this._appCount.set(resp.totalResults);
        this._appsLastFetched.set(new Date());
        this._appsStale.set(false);
        this.clearErrors('apps-full');
      }),
      map(() => undefined as void),
      catchError(err => { this.addError('apps-full', err); return of(undefined as void); }),
      finalize(() => {
        this._isLoadingApps.set(false);
        this._inFlightLoadApps = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this._inFlightLoadApps;
  }

  // loadSpaces() — see loadOrgs(). Drains /pp/v1/cf/spaces/{guid}.
  // For 2500+-space CFs on adepttech this is the slowest per-CF cost
  // (~12-15 s wall-clock), so this is the loader to defer or skip when
  // a consumer only needs orgs/apps.
  loadSpaces(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'loadSpaces' });
    if (!this._spacesStale() && this._spacesLastFetched() !== null && this._spaces().length > 0) {
      this.diagnostics?.emitCounter('cache-hit', { service: 'EndpointDataService', method: 'loadSpaces' });
      return of(undefined);
    }
    if (this._inFlightLoadSpaces) {
      this.diagnostics?.emitCounter('in-flight-hit', { service: 'EndpointDataService', method: 'loadSpaces' });
      return this._inFlightLoadSpaces;
    }
    this.diagnostics?.emitCounter('cache-miss', { service: 'EndpointDataService', method: 'loadSpaces' });
    this._isLoadingSpaces.set(true);
    this._inFlightLoadSpaces = drainCfPages<StSpace>(this.http, `/pp/v1/cf/spaces/${this.guid}`, 'enrich=none').pipe(
      this.timedDrain('spaces'),
      // Stamp on success only — see loadOrgs.
      tap(resp => {
        this._spaces.set(resp.resources);
        this._spacesLastFetched.set(new Date());
        this._spacesStale.set(false);
        this.clearErrors('spaces-full');
      }),
      map(() => undefined as void),
      catchError(err => { this.addError('spaces-full', err); return of(undefined as void); }),
      finalize(() => {
        this._isLoadingSpaces.set(false);
        this._inFlightLoadSpaces = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    return this._inFlightLoadSpaces;
  }

  // -------- Staleness + force-refresh API --------------------------------
  // Mutation sources call applyCascade(key) after a successful write; this
  // walks the cascade-registry entry and flips the matching stale flags.
  // loadX()/loadDetails() treat stale === true as "not cached" and will
  // refetch on the next read. Components that want to surface the in-flight
  // refresh (spinner overlay etc.) read the public xStale Signals.
  //
  // refreshX() is the explicit force path used by Refresh buttons and any
  // caller that wants to bypass the cache regardless of stale state. Two
  // concurrent refreshX() calls fire two HTTP requests in parallel — refresh
  // is a user-initiated action and we don't coalesce; last-write-wins on the
  // resulting signal is acceptable for this use case.

  // -------- Local-cache patch helpers (used by Cnsi*Source mutations) ------
  // These give the source classes a typed way to keep EndpointDataService's
  // cache consistent with the server after a successful mutation. Patching
  // is intentionally narrow: filter-out by guid for delete; push for create;
  // merge by guid for update. Each helper is idempotent — a remove on an
  // already-absent guid is a no-op; an add of an existing guid replaces.

  removeOrg(guid: string): void {
    this._orgs.update(curr => curr.filter(o => (o as { guid?: string }).guid !== guid));
    this._orgCount.update(n => Math.max(0, n - 1));
  }
  addOrg(org: StOrg): void {
    this._orgs.update(curr => {
      const idx = curr.findIndex(o => (o as { guid?: string }).guid === (org as { guid?: string }).guid);
      if (idx >= 0) { const next = [...curr]; next[idx] = org; return next; }
      return [...curr, org];
    });
    this._orgCount.update(n => n + 1);
  }
  updateOrg(guid: string, patch: Partial<StOrg>): void {
    this._orgs.update(curr => curr.map(o =>
      (o as { guid?: string }).guid === guid ? { ...o, ...patch } : o));
  }

  removeSpace(guid: string): void {
    this._spaces.update(curr => curr.filter(s => (s as { guid?: string }).guid !== guid));
  }
  addSpace(space: StSpace): void {
    this._spaces.update(curr => {
      const idx = curr.findIndex(s => (s as { guid?: string }).guid === (space as { guid?: string }).guid);
      if (idx >= 0) { const next = [...curr]; next[idx] = space; return next; }
      return [...curr, space];
    });
  }
  updateSpace(guid: string, patch: Partial<StSpace>): void {
    this._spaces.update(curr => curr.map(s =>
      (s as { guid?: string }).guid === guid ? { ...s, ...patch } : s));
  }

  // The app mutators keep recentApps in step with apps, so the home card's
  // recent list shows a create/update/delete without another load().
  removeApp(guid: string): void {
    this._apps.update(curr => curr.filter(a => (a as { guid?: string }).guid !== guid));
    // Refill from the full list (when loaded) so the next most recent app
    // takes the freed slot; entries already shown keep their own record.
    const recent = this._recentApps().filter(a => a.guid !== guid);
    const shown = new Set(recent.map(a => a.guid));
    this._recentApps.set(newestApps([...recent, ...this._apps().filter(a => !shown.has(a.guid))]));
    this._appCount.update(n => Math.max(0, n - 1));
  }
  addApp(app: StApp): void {
    this._apps.update(curr => {
      const idx = curr.findIndex(a => (a as { guid?: string }).guid === (app as { guid?: string }).guid);
      if (idx >= 0) { const next = [...curr]; next[idx] = app; return next; }
      return [...curr, app];
    });
    this.upsertRecentApp(app);
    this._appCount.update(n => n + 1);
  }
  updateApp(guid: string, patch: Partial<StApp>): void {
    this._apps.update(curr => curr.map(a =>
      (a as { guid?: string }).guid === guid ? { ...a, ...patch } : a));
    // An update bumps updatedAt, so an app outside the recent list can join
    // it — but only when the full list holds the whole record to add.
    const recent = this._recentApps().find(a => a.guid === guid);
    const app = recent ? { ...recent, ...patch } : this._apps().find(a => a.guid === guid);
    if (app) {
      this.upsertRecentApp(app);
    }
  }

  private upsertRecentApp(app: StApp): void {
    this._recentApps.update(curr => newestApps([app, ...curr.filter(a => a.guid !== app.guid)]));
  }

  removeServiceInstance(guid: string): void {
    this._serviceInstances.update(curr => curr.filter(si => (si as { guid?: string }).guid !== guid));
    this._serviceInstancesCount.update(n => Math.max(0, n - 1));
  }
  addServiceInstance(si: StServiceInstance): void {
    this._serviceInstances.update(curr => {
      const idx = curr.findIndex(x => (x as { guid?: string }).guid === (si as { guid?: string }).guid);
      if (idx >= 0) { const next = [...curr]; next[idx] = si; return next; }
      return [...curr, si];
    });
    this._serviceInstancesCount.update(n => n + 1);
  }
  updateServiceInstance(guid: string, patch: Partial<StServiceInstance>): void {
    this._serviceInstances.update(curr => curr.map(si =>
      (si as { guid?: string }).guid === guid ? { ...si, ...patch } : si));
  }

  removeServiceCredentialBinding(guid: string): void {
    this._serviceCredentialBindings.update(curr =>
      curr.filter(b => (b as { guid?: string }).guid !== guid));
  }

  // -------- Staleness + cascade ---------------------------------------------

  markStale(entity: EntityKind): void {
    switch (entity) {
      case 'orgs': this._orgsStale.set(true); break;
      case 'apps': this._appsStale.set(true); break;
      case 'spaces': this._spacesStale.set(true); break;
      case 'routes': this._routesStale.set(true); break;
      case 'serviceInstances': this._serviceInstancesStale.set(true); break;
      case 'serviceOfferings': this._serviceOfferingsStale.set(true); break;
      case 'servicePlans': this._servicePlansStale.set(true); break;
      case 'serviceBrokers': this._serviceBrokersStale.set(true); break;
      case 'serviceCredentialBindings': this._serviceCredentialBindingsStale.set(true); break;
    }
  }

  applyCascade(key: CascadeKey): void {
    this.diagnostics?.emitCounter('cascade-apply', { service: 'EndpointDataService', key });
    for (const entity of cascadeFor(key)) {
      this.markStale(entity);
    }
  }

  refreshOrgs(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'refreshOrgs' });
    this._isLoadingOrgs.set(true);
    return drainCfPages<StOrg>(this.http, `/pp/v1/cf/orgs/${this.guid}`).pipe(
      this.timedDrain('orgs'),
      // Stamp on success only — see loadOrgs.
      tap(resp => {
        this._orgs.set(resp.resources);
        this._orgCount.set(resp.totalResults);
        this._orgsLastFetched.set(new Date());
        this._orgsStale.set(false);
        this.clearErrors('orgs-full');
      }),
      map(() => undefined as void),
      catchError(err => { this.addError('orgs-full', err); return of(undefined as void); }),
      finalize(() => {
        this._isLoadingOrgs.set(false);
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    ) as Observable<void>;
  }

  refreshApps(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'refreshApps' });
    this._isLoadingApps.set(true);
    return drainCfPages<StApp>(this.http, `/pp/v1/cf/apps/${this.guid}`).pipe(
      this.timedDrain('apps'),
      // Stamp on success only — see loadOrgs.
      tap(resp => {
        this._apps.set(resp.resources);
        // The full list is newer than the recent list load() fetched.
        this._recentApps.set(newestApps(resp.resources));
        this._appCount.set(resp.totalResults);
        this._appsLastFetched.set(new Date());
        this._appsStale.set(false);
        this.clearErrors('apps-full');
      }),
      map(() => undefined as void),
      catchError(err => { this.addError('apps-full', err); return of(undefined as void); }),
      finalize(() => {
        this._isLoadingApps.set(false);
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    ) as Observable<void>;
  }

  refreshSpaces(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'refreshSpaces' });
    this._isLoadingSpaces.set(true);
    return drainCfPages<StSpace>(this.http, `/pp/v1/cf/spaces/${this.guid}`, 'enrich=none').pipe(
      this.timedDrain('spaces'),
      // Stamp on success only — see loadOrgs.
      tap(resp => {
        this._spaces.set(resp.resources);
        this._spacesLastFetched.set(new Date());
        this._spacesStale.set(false);
        this.clearErrors('spaces-full');
      }),
      map(() => undefined as void),
      catchError(err => { this.addError('spaces-full', err); return of(undefined as void); }),
      finalize(() => {
        this._isLoadingSpaces.set(false);
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    ) as Observable<void>;
  }

  refreshDetails(): Observable<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'refreshDetails' });
    this._isLoadingDetails.set(true);
    return merge(
      this.refreshOrgs(),
      this.refreshApps(),
      this.refreshSpaces(),
    ).pipe(
      timeout(120_000),
      finalize(() => {
        this._isLoadingDetails.set(false);
        this._detailsLastFetched.set(new Date());
        this.shim.write(this.guid, this.currentData());
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    ) as Observable<void>;
  }

  // -----------------------------------------------------------------------

  // loadServicesCounts() fetches the four cnsi-scoped services-domain counts
  // in parallel via the existing `?return=counts` convention. Used by the
  // home-card services tile and by anywhere else that needs cheap totals
  // before the full lists are loaded. Per-entity errors are captured but
  // do not block the other counts. Returns Promise<void> rather than
  // Observable<void> — no legacy consumer needs the Observable wrapper
  // (services slice convention).
  //
  // Bindings are app-scoped on the wire (no cnsi-scoped credential-bindings
  // endpoint exists) so no binding count is computed here. Bindings counts
  // derive from the per-app loaded list as needed.
  async loadServicesCounts(): Promise<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'loadServicesCounts' });
    this._isLoadingServicesCounts.set(true);

    type CountsResp = { totalResults: number };
    const fetch = (path: string, errKey: string): Promise<CountsResp> => firstValueFrom(
      this.http.get<CountsResp>(path).pipe(
        catchError(err => {
          this.addError(errKey, err);
          return of({ totalResults: 0 } as CountsResp);
        }),
      ),
    );

    try {
      const [insts, offerings, plans, brokers] = await Promise.all([
        fetch(`/pp/v1/cf/service_instances/${this.guid}?return=counts`, 'service-instances-counts'),
        fetch(`/pp/v1/cf/service_offerings/${this.guid}?return=counts`, 'service-offerings-counts'),
        fetch(`/pp/v1/cf/service_plans/${this.guid}?return=counts`, 'service-plans-counts'),
        fetch(`/pp/v1/cf/service_brokers/${this.guid}?return=counts`, 'service-brokers-counts'),
      ]);
      this._serviceInstancesCount.set(insts.totalResults);
      this._serviceOfferingsCount.set(offerings.totalResults);
      this._servicePlansCount.set(plans.totalResults);
      this._serviceBrokersCount.set(brokers.totalResults);
    } finally {
      this._isLoadingServicesCounts.set(false);
      this._servicesCountsLastFetched.set(new Date());
    }
  }

  // loadServicesDetails() fetches the four cnsi-scoped services-domain lists
  // (instances, offerings, plans, brokers) at ?return=summary so consumers
  // get name + ref-chain population in one round-trip per list. Mirrors
  // loadDetails()'s warm-cache short-circuit + bounded per_page semantics.
  // Bindings stay app-scoped on the wire — load them per-app where needed.
  async loadServicesDetails(): Promise<void> {
    this.diagnostics?.emitCounter('service-call-count', { service: 'EndpointDataService', method: 'loadServicesDetails' });
    // Warm only when BOTH bundles have actually been fetched. Gating on one
    // shared stamp let a marketplace write-back (offerings+plans only)
    // short-circuit this method and leave _serviceInstances permanently
    // empty for every reader of serviceInstances() (#5755).
    if (this._serviceInstancesFetchedAt() !== null && this._serviceOfferingsFetchedAt() !== null
      && !this._serviceInstancesStale()) {
      this.diagnostics?.emitCounter('cache-hit', { service: 'EndpointDataService', method: 'loadServicesDetails' });
      return;
    }
    this.diagnostics?.emitCounter('cache-miss', { service: 'EndpointDataService', method: 'loadServicesDetails' });
    this._isLoadingServicesDetails.set(true);

    const detailPerPage = 500;
    type Paged<T> = { resources: T[]; totalResults?: number; pagination?: { totalResults?: number } };
    const totalOf = <T>(r: Paged<T>): number => r.pagination?.totalResults ?? r.totalResults ?? r.resources.length;
    // A swallowed failure must not look like "fetched, and there are none".
    // The empty fallback below keeps the Promise.all shape, but the slice it
    // belongs to is then neither written nor stamped, so its accessor stays
    // cold and the next consumer refetches rather than pre-seeding from []
    // (#5755). The error itself only reaches errors(), so nothing else marks
    // this path — which is why the empty list appeared with no toast.
    const failed = new Set<string>();
    const fetch = <T>(path: string, errKey: string): Promise<Paged<T>> => firstValueFrom(
      this.http.get<Paged<T>>(path).pipe(
        catchError(err => {
          this.addError(errKey, err);
          failed.add(errKey);
          return of({ resources: [], totalResults: 0 } as Paged<T>);
        }),
      ),
    );

    try {
      const [insts, offerings, plans, brokers] = await Promise.all([
        fetch<StServiceInstance>(`/pp/v1/cf/service_instances/${this.guid}?return=summary&per_page=${detailPerPage}&page=1`, 'service-instances-full'),
        fetch<StServiceOffering>(`/pp/v1/cf/service_offerings/${this.guid}?return=summary&per_page=${detailPerPage}&page=1`, 'service-offerings-full'),
        fetch<StServicePlan>(`/pp/v1/cf/service_plans/${this.guid}?return=summary&per_page=${detailPerPage}&page=1`, 'service-plans-full'),
        fetch<StServiceBroker>(`/pp/v1/cf/service_brokers/${this.guid}?return=summary&per_page=${detailPerPage}&page=1`, 'service-brokers-full'),
      ]);
      // Each slice is written only if its own fetch succeeded — a failure
      // must leave whatever was already cached alone rather than replacing
      // good data with the empty fallback.
      if (!failed.has('service-instances-full')) {
        this._serviceInstances.set(insts.resources.map(si => ({ ...si, cnsiGuid: this.guid })));
        this._serviceInstancesStale.set(false);
        this._serviceInstancesCount.set(totalOf(insts));
      }
      if (!failed.has('service-offerings-full')) {
        this._serviceOfferings.set(offerings.resources.map(o => ({ ...o, cnsiGuid: this.guid })));
        this._serviceOfferingsCount.set(totalOf(offerings));
      }
      if (!failed.has('service-plans-full')) {
        this._servicePlans.set(plans.resources.map(p => ({ ...p, cnsiGuid: this.guid })));
        this._servicePlansCount.set(totalOf(plans));
      }
      if (!failed.has('service-brokers-full')) {
        this._serviceBrokers.set(brokers.resources.map(b => ({ ...b, cnsiGuid: this.guid })));
        this._serviceBrokersCount.set(totalOf(brokers));
      }
    } finally {
      this._isLoadingServicesDetails.set(false);
      const now = new Date();
      // Stamp only what actually landed. A stamped-but-empty bundle is the
      // whole defect: it reads as a hot cache and suppresses the refetch.
      if (!failed.has('service-instances-full')) this._serviceInstancesFetchedAt.set(now);
      if (!failed.has('service-offerings-full')) this._serviceOfferingsFetchedAt.set(now);
      if (failed.size === 0) this._servicesDetailsLastFetched.set(now);
    }
  }

  // Read accessor for the offerings + plans bundle. Returns null when no
  // services-details fetch has completed yet (cache cold). Used by the
  // marketplace signal-config to decide whether to pre-seed its
  // CnsiServiceOfferingsSource from the registry's pre-warmed cache
  // instead of re-firing the offerings HTTP call.
  serviceOfferingsAndPlans(): { offerings: StServiceOffering[], plans: StServicePlan[] } | null {
    if (this._serviceOfferingsFetchedAt() === null) return null;
    return { offerings: this._serviceOfferings(), plans: this._servicePlans() };
  }

  // Read accessor for the instances + brokers bundle. Returns null when no
  // services-details fetch has completed yet (cache cold). Used by the
  // services-instances signal-config to decide whether to pre-seed its
  // CnsiServiceInstancesSource from the registry's pre-warmed cache
  // instead of re-firing the instances HTTP call.
  serviceInstancesAndBrokers(): { instances: StServiceInstance[], brokers: StServiceBroker[] } | null {
    // Stale counts as cold: a bind/unbind marked the slice via
    // applyCascade/markStale, so pre-seeding from it would resurrect the
    // pre-mutation rows (boundApps included). Forcing the null path makes
    // the consumer refetch, whose setter below clears the flag.
    if (this._serviceInstancesFetchedAt() === null || this._serviceInstancesStale()) return null;
    return { instances: this._serviceInstances(), brokers: this._serviceBrokers() };
  }

  // Setter used by the marketplace signal-config after its orchestrator
  // load() completes. Stamps the services-details timestamp so subsequent
  // reads via serviceOfferingsAndPlans() see a hot cache. Plans may be []
  // when the writer only had offerings in scope — that's fine; the cache
  // gate is the timestamp, not array length.
  setServiceOfferingsAndPlans(offerings: StServiceOffering[], plans: StServicePlan[]): void {
    this._serviceOfferings.set(offerings);
    this._servicePlans.set(plans);
    this._serviceOfferingsFetchedAt.set(new Date());
  }

  // Setter used by the services-instances signal-config after its
  // orchestrator load() completes. Mirrors the offerings setter shape;
  // brokers may be [] when the writer only had instances in scope.
  setServiceInstancesAndBrokers(instances: StServiceInstance[], brokers: StServiceBroker[]): void {
    this._serviceInstances.set(instances);
    this._serviceBrokers.set(brokers);
    this._serviceInstancesStale.set(false);
    this._serviceInstancesFetchedAt.set(new Date());
  }

  currentData(): StEndpointData {
    return {
      orgs: this._orgs(),
      orgCount: this._orgCount(),
      apps: this._apps(),
      recentApps: this._recentApps(),
      appCount: this._appCount(),
      spaces: this._spaces(),
      routeCount: this._routeCount(),
    };
  }

  // Drop recorded errors for one resource slice. Called from the drain
  // success paths so a recovered slice stops reporting its old failure —
  // without this a failed-then-retried drain leaves a stale error that the
  // list error surfaces keep rendering forever.
  private clearErrors(resource: string): void {
    this._errors.update(errors => errors.some(e => e.resource === resource)
      ? errors.filter(e => e.resource !== resource)
      : errors);
  }

  private addError(resource: string, err: unknown): void {
    this._errors.update(errors => [...errors, {
      resource,
      severity: 'error' as const,
      message: extractHttpErrorMessage(err),
      recoverable: true,
      detail: err,
    }]);
  }
}
