import { EffectRef, Injectable, Injector, Signal, WritableSignal, computed, effect, inject, runInInjectionContext, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type { SignalListDropdownOption } from '@stratosui/core';
import { ListStateStore, naturalCompare, textFilterMatches } from '@stratosui/core';
import { EndpointDataRegistry } from '../../../services/endpoint-data/endpoint-data.registry';
import type { EndpointDataService } from '../../../services/endpoint-data/endpoint-data.service';
import { ViewPipeline, SortSpec } from '../../../services/data-sources/view-pipeline';
import { EntityDeleteController } from '../../../services/deletes/entity-delete.controller';
import type { DeleteOutcome } from '../../../services/deletes/delete-event.types';
import { runCfDelete } from '../../../services/deletes/run-cf-delete';
import { routeEntityType } from '../../../cf-entity-types';
import type { StRoute, StRoutesResponse } from '../../../services/endpoint-data/stratos-types';
import type { StratosJob } from '../../../services/async-jobs/async-job.types';

// Shape of the backend bulk endpoints' JSON response
// (POST /pp/v1/cf/routes/:cnsi/bulk/{delete,unmap}). Per-guid outcome plus
// roll-up counts. `pending` items have an async CF job tracking completion,
// so the UI treats succeeded+pending as the non-error count.
export type BulkItemState = 'COMPLETE' | 'FAILED' | 'PENDING';

export interface BulkItemResult {
  readonly guid: string;
  readonly state: BulkItemState;
  readonly errors?: readonly { code: string; message: string }[];
  // StratosJob handoff for PENDING items (frontend polls it). Absent when
  // the item settled in the fast path or the async tracker is unwired.
  readonly job?: StratosJob;
}

export interface BulkResult {
  readonly results: readonly BulkItemResult[];
  readonly succeeded: number;
  readonly failed: number;
  readonly pending: number;
  // Set by Stratos, not the backend: apps whose routes or service bindings
  // could not be read for the cleanup, so they may be left behind.
  readonly cleanupUnread?: readonly string[];
}

// Routes list config service — single-CNSI, single-space. Analog of
// CfSpacesSignalConfigService, but routes are not carried on
// EndpointDataService (home-page only caches route COUNT, not the full
// list), so this service owns its own fetch against
// GET /pp/v1/cf/routes/:cnsi and filters down to one space client-side.
//
// Paying to drain every route + every destination on home-page load would
// balloon the route-count card's cost, so the full-drain path is triggered
// lazily, only when a user navigates into a space's Routes tab. Routes in
// other spaces get materialised too (cheap at CAPI scale), then filtered
// before handing to the ViewPipeline.
@Injectable({ providedIn: 'root' })
export class CfRoutesSignalConfigService {
  private readonly http = inject(HttpClient);
  private readonly registry = inject(EndpointDataRegistry);
  private readonly injector = inject(Injector);
  private readonly deleteController = inject(EntityDeleteController);

  private endpointDataService?: EndpointDataService;
  private cnsiGuid = '';
  // Empty string = show all routes for the CNSI (the CF-level Routes tab).
  // Non-empty = narrow to that space only (the per-space Routes tab).
  private spaceGuid = '';

  private readonly state = inject(ListStateStore).bind('cf-routes', {
    viewMode: 'card',
    pageSize: [6, 25],
    pageIndex: [0, 0],
    sort: [{ field: 'url', direction: 'asc' }, { field: 'url', direction: 'asc' }],
  });

  readonly filter: WritableSignal<(route: StRoute) => boolean> = signal(() => true);
  readonly sort = this.state.sort as WritableSignal<SortSpec<StRoute>>;
  readonly pageSize = this.state.pageSize;
  readonly pageIndex = this.state.pageIndex;
  readonly nameFilter: WritableSignal<string> = signal('');
  // Org / Space filters — used by the CF-level routes page where routes
  // across every org show up; null = no constraint. The per-space page
  // doesn't populate either (it's already scoped via spaceGuid).
  // Selecting an org constrains the Space dropdown to spaces in that org.
  readonly selectedOrg: WritableSignal<string | null> = signal(null);
  readonly selectedSpace: WritableSignal<string | null> = signal(null);
  readonly viewMode = this.state.viewMode;

  // Raw route list as returned by the backend for this CNSI. We keep the
  // unfiltered list in the writable signal and project the space-filtered
  // view via a computed — symmetric with how CfSpacesSignalConfigService
  // narrows per-CNSI spaces down to one org.
  private readonly _allRoutes: WritableSignal<StRoute[]> = signal([]);

  readonly routes: Signal<StRoute[]> = computed(() => {
    const all = this._allRoutes();
    // CF-level page passes no space — show every route in the CNSI.
    if (!this.spaceGuid) return all;
    return all.filter(r => r.spaceGuid === this.spaceGuid);
  });

  view!: ViewPipeline<StRoute>;

  // Captured so a re-entry (root singleton, but initialize() runs per mount)
  // destroys the prior effects instead of stacking them per navigation.
  private filterEffect?: EffectRef;
  private cascadeEffect?: EffectRef;

  private readonly _sortExtractors: WritableSignal<Map<string, (row: StRoute) => unknown>> = signal(new Map());

  private readonly _hasLoadedOnce = signal(false);
  readonly hasLoadedOnce: Signal<boolean> = this._hasLoadedOnce.asReadonly();

  initialize(cnsiGuid: string, spaceGuid?: string): void {
    // New scope → new data set: drop any page position the previous
    // scope left behind (#5670). Same scope re-entry keeps position.
    this.state.resetPageOnScopeChange(`${cnsiGuid}|${spaceGuid ?? ''}`);
    this.cnsiGuid = cnsiGuid;
    this.spaceGuid = spaceGuid ?? '';
    // Acquire the endpoint-data service so its apps() signal is live —
    // the Route cell's per-app-guid segments lean on apps() to resolve
    // app names.
    this.endpointDataService = this.registry.acquire(cnsiGuid);
    this.view = new ViewPipeline<StRoute>(
      this.routes,
      this.filter,
      this.sort,
      this.pageSize,
      this.pageIndex,
      this._sortExtractors.asReadonly(),
    );
    // Kick off the endpoint-data load so apps() populates; swallow errors
    // since a route list without app name lookups still renders (GUIDs
    // resolve to '—').
    void firstValueFrom(this.endpointDataService.loadDetails()).catch((): void => undefined);
    // Fetch the route list itself; errors here do surface because without
    // them the page has nothing to show.
    void this.fetchRoutes();
    this.filterEffect?.destroy();
    this.cascadeEffect?.destroy();
    runInInjectionContext(this.injector, () => {
      this.filterEffect = effect(() => {
        const q = this.nameFilter().trim().toLowerCase();
        const org = this.selectedOrg();
        const space = this.selectedSpace();
        // orgGuidBySpaceGuid is a computed reading spaces(); accessing it
        // inside the effect re-registers the dependency so the filter
        // re-derives when spaces load or the user switches orgs.
        const orgGuidBySpaceGuid = this.orgGuidBySpaceGuid();
        this.filter.set((r: StRoute) => {
          if (org && orgGuidBySpaceGuid.get(r.spaceGuid) !== org) return false;
          if (space && r.spaceGuid !== space) return false;
          if (q && !(textFilterMatches(r.url ?? '', q))) return false;
          return true;
        });
      });
      // Reset Space when Org changes — the cascade rule. Stale space
      // selections in a now-hidden org would silently filter to empty.
      this.cascadeEffect = effect(() => {
        const org = this.selectedOrg();
        const space = this.selectedSpace();
        if (!space) return;
        if (org === null) return;
        const orgGuidBySpaceGuid = this.orgGuidBySpaceGuid();
        if (orgGuidBySpaceGuid.get(space) !== org) {
          this.selectedSpace.set(null);
        }
      });
    });
  }

  // Access to the endpoint-data service's apps signal so the component can
  // resolve app-guid → app-name for the Route cell segments.
  get endpointData(): EndpointDataService | undefined {
    return this.endpointDataService;
  }

  // spaceGuid → space-name lookup, used by the CF-level routes page to
  // show which space each route lives in without the per-row having to
  // repeat the lookup. Built from EndpointDataService.spaces() so the
  // mapping updates as the home-page parallelization work populates
  // the per-CNSI spaces list.
  readonly spaceNameByGuid: Signal<Map<string, string>> = computed(() => {
    const map = new Map<string, string>();
    const spaces = this.endpointDataService?.spaces() ?? [];
    for (const s of spaces) {
      map.set(s.guid, s.name);
    }
    return map;
  });

  // orgGuid → orgName, keyed off the same spaces signal (each space
  // knows its org and the endpoint-data service tracks the org list
  // independently). The CF-level routes page can render CF/Space/Org
  // context per row via this + spaceNameByGuid.
  readonly orgNameByGuid: Signal<Map<string, string>> = computed(() => {
    const map = new Map<string, string>();
    const orgs = this.endpointDataService?.orgs() ?? [];
    for (const o of orgs) {
      map.set(o.guid, o.name);
    }
    return map;
  });

  // spaceGuid → orgGuid, for composing the space → org link without a
  // second Map lookup at the row level.
  readonly orgGuidBySpaceGuid: Signal<Map<string, string>> = computed(() => {
    const map = new Map<string, string>();
    const spaces = this.endpointDataService?.spaces() ?? [];
    for (const s of spaces) {
      map.set(s.guid, s.orgGuid);
    }
    return map;
  });

  // Loading flags for the Org / Space toolbar dropdowns — surface a
  // spinner while the per-CF EndpointDataService drains orgs / spaces.
  readonly isLoadingOrgs: Signal<boolean> = computed(() =>
    this.endpointDataService?.isLoadingOrgs() ?? false
  );
  readonly isLoadingSpaces: Signal<boolean> = computed(() =>
    this.endpointDataService?.isLoadingSpaces() ?? false
  );

  // Org options for the CF-level page's Organization filter dropdown.
  // "All" is prepended as the null-value option. Sorted natural-order
  // (numeric-aware) so "org-2" comes before "org-10".
  readonly orgOptions: Signal<SignalListDropdownOption[]> = computed(() => {
    const orgs = this.endpointDataService?.orgs() ?? [];
    const opts: SignalListDropdownOption[] = [{ label: 'All', value: null }];
    const sorted = [...orgs].sort((a, b) => naturalCompare(a.name, b.name));
    for (const o of sorted) {
      opts.push({ label: o.name, value: o.guid });
    }
    return opts;
  });

  // Space options — cascade-aware.
  // - Org selected: list spaces in that org, label = space name, natural sort.
  // - Org = All: list every space, label = "<space> - <org>", sorted by
  //   space name then org name (both natural-sort). Lets the user pick a
  //   space directly without first narrowing to an org.
  readonly spaceOptions: Signal<SignalListDropdownOption[]> = computed(() => {
    const opts: SignalListDropdownOption[] = [{ label: 'All', value: null }];
    const spaces = this.endpointDataService?.spaces() ?? [];
    const org = this.selectedOrg();
    if (org) {
      const sorted = spaces
        .filter(s => s.orgGuid === org)
        .sort((a, b) => naturalCompare(a.name, b.name));
      for (const s of sorted) opts.push({ label: s.name, value: s.guid });
      return opts;
    }
    const orgNameByGuid = new Map((this.endpointDataService?.orgs() ?? []).map(o => [o.guid, o.name]));
    const augmented = spaces.map(s => ({
      guid: s.guid,
      spaceName: s.name,
      orgName: orgNameByGuid.get(s.orgGuid) ?? '',
    }));
    augmented.sort((a, b) => {
      const bySpace = naturalCompare(a.spaceName, b.spaceName);
      if (bySpace !== 0) return bySpace;
      return naturalCompare(a.orgName, b.orgName);
    });
    for (const s of augmented) opts.push({ label: `${s.spaceName} - ${s.orgName}`, value: s.guid });
    return opts;
  });

  // Every mount used to re-drain the whole route list, with no cache and no
  // in-flight guard — measured live, tabbing Routes → Summary → Routes issued
  // two full fetches, and two mounts close together would overlap outright.
  // EndpointDataService owns no full route slice to join (it keeps only
  // _routeCount, deliberately), so this service is the single owner and the
  // guard belongs here.
  //
  // Cached result is reused when it belongs to the current endpoint and the
  // cascade hasn't marked routes stale — a write that touches routes flips
  // routesStale, so post-mutation reads never serve a stale list. force=true
  // is for the user-driven and post-write paths that must see fresh data.
  private _routesInFlight: Promise<void> | null = null;
  private _routesFetchedFor: string | null = null;

  private fetchRoutes(force = false): Promise<void> {
    const stale = this.endpointDataService?.routesStale() ?? false;
    if (!force && !stale && this._routesFetchedFor === this.cnsiGuid && this._allRoutes().length > 0) {
      return Promise.resolve();
    }
    // A forced fetch always goes to the network; joining an in-flight read
    // could hand back a response that predates the write that forced it.
    if (!force && this._routesInFlight) return this._routesInFlight;
    const run = this.runFetchRoutes();
    this._routesInFlight = run;
    return run;
  }

  private async runFetchRoutes(): Promise<void> {
    const cnsiGuid = this.cnsiGuid;
    try {
      const resp = await firstValueFrom(
        this.http.get<StRoutesResponse>(`/pp/v1/cf/routes/${cnsiGuid}`),
      );
      this._allRoutes.set(resp?.resources ?? []);
      // Stamp on success only — a failed fetch must leave the cache cold so
      // the next mount retries instead of serving the failure.
      this._routesFetchedFor = cnsiGuid;
    } catch {
      // Swallow — errors surface via the list's generic error UI if wired;
      // we still flip hasLoadedOnce so the empty state renders instead of
      // a forever-loading spinner.
    } finally {
      this._hasLoadedOnce.set(true);
      this._routesInFlight = null;
    }
  }

  clearFilters(): void {
    this.nameFilter.set('');
    this.selectedOrg.set(null);
    this.selectedSpace.set(null);
    this.sort.set({ field: 'url', direction: 'asc' });
    this.pageIndex.set(0);
  }

  async refresh(): Promise<void> {
    await this.fetchRoutes(true);
    // Also refresh apps so recently-mapped routes pick up new names.
    // refreshApps() bypasses the cache guard — user-driven refresh always
    // re-fetches.
    if (this.endpointDataService) {
      try {
        await firstValueFrom(this.endpointDataService.refreshApps());
      } catch {
        // As above — StError surfacing owns user-visible messaging.
      }
    }
  }

  registerSortExtractor(fieldKey: string, extractor: (row: StRoute) => unknown): void {
    this._sortExtractors.update(curr => {
      const next = new Map(curr);
      next.set(fieldKey, extractor);
      return next;
    });
  }

  async deleteRoute(cnsiGuid: string, routeGuid: string): Promise<DeleteOutcome> {
    const outcome = await runCfDelete(this.deleteController, this.http, {
      cnsiGuid,
      entityKind: routeEntityType,
      deleteGuid: routeGuid,
      path: `/pp/v1/cf/routes/${cnsiGuid}/${routeGuid}`,
    });
    // The local _routes list lives on this config service (via fetchRoutes),
    // not on the EDS cache — re-fetch so the just-deleted row leaves the view.
    // The controller has already marked the routes/space/app slices stale for
    // the cross-tab UX. After an unknown result the re-fetch shows whether
    // the route is still there.
    await this.fetchRoutes(true);
    return outcome;
  }

  // Per-row Unmap on a route entry. Hits the single unmap_all endpoint,
  // which atomically PATCHes the route's destinations list to [] in one
  // CAPI call (replacing the old fan-out of N DELETEs, one per appGuid).
  // Backend returns 204. Caller still passes the appGuids it has on the
  // row so a route with no bindings short-circuits to a no-op without a
  // network round-trip.
  //
  // Refreshes the routes list on completion so the affected rows lose
  // their app pills. Errors propagate to the caller.
  async unmapAllAppsFromRoute(
    cnsiGuid: string,
    routeGuid: string,
    appGuids: readonly string[],
  ): Promise<void> {
    if (!appGuids.length) return;
    await firstValueFrom(this.http.post<void>(
      `/pp/v1/cf/routes/${cnsiGuid}/${routeGuid}/unmap_all`,
      {},
    ));
    await this.fetchRoutes(true);
  }

  // Bulk delete: destroys each route entity (which also unmaps any bound
  // apps). Backend returns a BulkResult with per-guid outcomes; pending
  // items carry an async CF job. Refreshes the list so deleted rows leave
  // the view.
  async bulkDeleteRoutes(cnsiGuid: string, routeGuids: string[]): Promise<BulkResult> {
    const result = await firstValueFrom(this.http.post<BulkResult>(
      `/pp/v1/cf/routes/${cnsiGuid}/bulk/delete`,
      { guids: routeGuids },
    ));
    await this.fetchRoutes(true);
    return result;
  }

  // Bulk unmap: atomically clears each route's destinations list (PATCH
  // destinations:[] per route), leaving the route entities in place.
  // Refreshes so the affected rows lose their app pills.
  async bulkUnmapRoutes(cnsiGuid: string, routeGuids: string[]): Promise<BulkResult> {
    const result = await firstValueFrom(this.http.post<BulkResult>(
      `/pp/v1/cf/routes/${cnsiGuid}/bulk/unmap`,
      { guids: routeGuids },
    ));
    await this.fetchRoutes(true);
    return result;
  }
}
