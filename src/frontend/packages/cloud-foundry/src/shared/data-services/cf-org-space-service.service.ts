import { Injectable, OnDestroy, Signal, WritableSignal, computed, effect, inject, signal, untracked } from '@angular/core';

import { endpointNameCompare, naturalCompare } from '@stratosui/core';
import {
  EndpointModel,
  EndpointsDataService,
} from '@stratosui/store';
import { IOrganization, ISpace } from '../../cf-api.types';
import { CF_ENDPOINT_TYPE } from '../../cf-types';
import { EndpointDataRegistry } from '../../services/endpoint-data/endpoint-data.registry';
import type { EndpointDataService } from '../../services/endpoint-data/endpoint-data.service';
import { CfOrgSpaceDebug, createCfOrgSpaceDebug } from './cf-org-space-debug';

/**
 * Signal-native cf/org/space picker state. `list` / `loading` / `select`
 * are signals; consumers read via signal-call and write via `.set()`.
 */
export interface CfOrgSpaceItem<T = any> {
  list: Signal<T[]>;
  loading: Signal<boolean>;
  /** Source-of-truth selection: read with `select()`, write with `select.set(v)`. */
  select: WritableSignal<string | null>;
}

const pending = (eds: EndpointDataService, fetched: Date | null, resource: string): boolean =>
  fetched === null && !eds.errors().some(err => err.resource === resource);

/**
 * Signal-native cf/org/space picker store.
 *
 * State of the world:
 * - Selection (`_cfSelected`, `_orgSelected`, `_spaceSelected`) are
 *   WritableSignals — single source of truth.
 * - Org and space lists are sourced from the per-CNSI
 *   `EndpointDataService` (acquired through `EndpointDataRegistry`),
 *   not fetched directly. The registry already drains orgs+spaces on
 *   home / wall navigation, so the picker reuses the warmed cache.
 * - Cascade (cf change clears org+space, org change clears space) and
 *   singleton auto-pick are `effect()` reactions to the selection
 *   signals. No rxjs operators in the control flow.
 * - `cf/org/space.select` is the selection WritableSignal itself.
 * - The connected-CF-endpoint list comes from `EndpointsDataService`
 *   signals — no ngrx store dependency.
 *
 * This service relies on OnDestroy, so must be `provided` by a component.
 */
@Injectable({
  providedIn: 'root'
})
export class CfOrgSpaceDataService implements OnDestroy {
  private endpointsService = inject(EndpointsDataService);
  private endpointRegistry = inject(EndpointDataRegistry);

  // Per-CNSI acquired EndpointDataService handles. Each handle is
  // released on destroy. The registry refcounts so multiple acquirers
  // (this picker + a wall page + the home cards) share one drain.
  private _edsByCnsi = signal<Map<string, EndpointDataService>>(new Map());

  private debug: CfOrgSpaceDebug = createCfOrgSpaceDebug();

  // === Selection state (source of truth) ===
  private _cfSelected = signal<string | null>(null);
  private _orgSelected = signal<string | null>(null);
  private _spaceSelected = signal<string | null>(null);

  // === Data state ===
  // org and space lists are now sourced from EndpointDataService via the
  // `_edsByCnsi` handle map (declared earlier). _orgFetching /
  // _spaceFetching mirror EDS.isLoadingOrgs / isLoadingSpaces for the
  // currently selected CF / org pair, and the wait before those loads, so
  // consumers keep their existing org.loading / space.loading API surface.
  private _orgFetching = signal(false);
  private _spaceFetching = signal(false);

  private _autoSelectEnabled = signal(false);

  // === Connected CF endpoints ===
  // Wave 2 (W36-B): sourced from `EndpointsDataService` signals rather
  // than `connectedEndpointsOfTypesSelector`. Sorting is done in a
  // `computed` over the service Map; the legacy rxjs `filter`+`map`
  // pipeline is no longer needed.
  private connectedCfList: Signal<EndpointModel[]> = computed(() => {
    const cfs = Array.from(this.endpointsService.endpoints().values())
      .filter(e => e.cnsi_type === CF_ENDPOINT_TYPE && e.connectionStatus === 'connected');
    const compare = endpointNameCompare(cfs.map(e => e.name));
    return cfs.sort((a, b) => compare(a.name, b.name));
  });

  // === Public derived signals ===
  /** Orgs for the currently-selected cnsi. Reads from EndpointDataService
   *  via the per-CNSI handle (already drained by the registry). Empty
   *  until the drain lands. Sorted by name (natural compare) so org_2
   *  lands between org_1 and org_3, not after org_19 — CAPI returns
   *  creation order by default which isn't useful for scanning. */
  public orgList: Signal<{ guid: string; name: string }[]> = computed(() => {
    const cnsi = this._cfSelected();
    if (!cnsi) return [];
    const eds = this._edsByCnsi().get(cnsi);
    const list = eds ? eds.orgs() : [];
    return [...list].sort((a, b) => naturalCompare(a.name, b.name));
  });

  /** Spaces for the currently-selected (cnsi, org). Reads from EDS too —
   *  filters EDS.spaces() by orgGuid. Sorted by name for the same reason
   *  as orgList. */
  public spaceList: Signal<{ guid: string; name: string }[]> = computed(() => {
    const cnsi = this._cfSelected();
    const org = this._orgSelected();
    if (!cnsi || !org) return [];
    const eds = this._edsByCnsi().get(cnsi);
    if (!eds) return [];
    const list = eds.spaces().filter(s => s.orgGuid === org);
    return [...list].sort((a, b) => naturalCompare(a.name, b.name));
  });

  // === Public signal-native CfOrgSpaceItem API ===
  public cf!: CfOrgSpaceItem<EndpointModel>;
  public org!: CfOrgSpaceItem<IOrganization>;
  public space!: CfOrgSpaceItem<ISpace>;
  public isLoading!: Signal<boolean>;

  constructor() {
    this.debug.log('service:construct');

    // Build the signal-native picker triples: `list` / `loading` are
    // signals and `select` is the selection WritableSignal.
    const cfLoading = computed(() => this.connectedCfList().length === 0);
    this.cf = {
      list: this.connectedCfList,
      loading: cfLoading,
      select: this._cfSelected,
    };
    this.org = {
      list: this.orgList as Signal<IOrganization[]>,
      loading: this._orgFetching.asReadonly(),
      select: this._orgSelected,
    };
    this.space = {
      list: this.spaceList as Signal<ISpace[]>,
      loading: this._spaceFetching.asReadonly(),
      select: this._spaceSelected,
    };
    this.isLoading = computed(() =>
      this.connectedCfList().length === 0 || this._orgFetching() || this._spaceFetching()
    );

    // === Effects ===

    // Acquire an EndpointDataService for the selected CNSI. The registry
    // refcounts and drives the orgs+spaces drain via its own card/details
    // queue. Reading EDS.orgs() / EDS.spaces() is reactive — the picker's
    // orgList / spaceList computeds (below) re-evaluate as soon as the
    // drain lands. Eliminates the previous duplicate `/pp/v1/cf/orgs/...`
    // and `/pp/v1/cf/org/.../spaces` fetches that were redundant with the
    // home-card / wall hydration the registry already drives.
    effect(() => {
      const cnsi = this._cfSelected();
      if (!cnsi) return;
      const cur = untracked(() => this._edsByCnsi());
      if (cur.has(cnsi)) return;
      const eds = this.endpointRegistry.acquire(cnsi);
      untracked(() => this._edsByCnsi.update(m => {
        const n = new Map(m);
        n.set(cnsi, eds);
        return n;
      }));
    });

    // Mirror EDS loading state into the picker's loading signals so
    // consumers don't have to know about the EDS handle layer. The registry
    // loads the counts of a CF before its lists, so a list that is neither
    // there nor failed counts as loading: otherwise the empty select could be
    // opened in between, and closed again when the load started.
    effect(() => {
      const cnsi = this._cfSelected();
      if (!cnsi) { untracked(() => this._orgFetching.set(false)); return; }
      const eds = this._edsByCnsi().get(cnsi);
      const loading = !!eds && (eds.isLoadingOrgs() || pending(eds, eds.orgsLastFetched(), 'orgs-full'));
      untracked(() => this._orgFetching.set(loading));
    });
    effect(() => {
      const cnsi = this._cfSelected();
      const orgGuid = this._orgSelected();
      if (!cnsi || !orgGuid) { untracked(() => this._spaceFetching.set(false)); return; }
      const eds = this._edsByCnsi().get(cnsi);
      const loading = !!eds && (eds.isLoadingSpaces() || pending(eds, eds.spacesLastFetched(), 'spaces-full'));
      untracked(() => this._spaceFetching.set(loading));
    });

    // Cascade: cf change clears org and space — but skip on null→non-null
    // transition so an initial (cf, org, space) selection written
    // back-to-back isn't wiped by the cascade firing on a microtask after
    // the org/space writes.
    let prevCf: string | null = this._cfSelected();
    effect(() => {
      const cf = this._cfSelected();
      if (cf === prevCf) { return; }
      const wasNull = prevCf === null;
      prevCf = cf;
      if (!wasNull) {
        untracked(() => {
          this._orgSelected.set(null);
          this._spaceSelected.set(null);
        });
      }
    });

    // Cascade: org change clears space — same null→non-null skip rule.
    let prevOrg: string | null = this._orgSelected();
    effect(() => {
      const org = this._orgSelected();
      if (org === prevOrg) { return; }
      const wasNull = prevOrg === null;
      prevOrg = org;
      if (!wasNull) {
        untracked(() => this._spaceSelected.set(null));
      }
    });

    // Auto-pick: opt-in singleton selection.
    effect(() => {
      if (!this._autoSelectEnabled()) { return; }
      const orgs = this.orgList();
      if (orgs.length === 1 && !untracked(() => this._orgSelected())) {
        untracked(() => this._orgSelected.set(orgs[0].guid));
      }
    });
    effect(() => {
      if (!this._autoSelectEnabled()) { return; }
      const spaces = this.spaceList();
      if (spaces.length === 1 && !untracked(() => this._spaceSelected())) {
        untracked(() => this._spaceSelected.set(spaces[0].guid));
      }
    });
  }

  /**
   * Opt-in singleton auto-pick. After this is called, the next-arriving
   * org list with exactly one entry auto-selects that org; same for
   * spaces. Used by create-application; the add-service-instance wizard
   * does not call this so users always pick org/space explicitly.
   */
  public enableAutoSelectors() {
    this._autoSelectEnabled.set(true);
  }

  ngOnDestroy(): void {
    // Release acquired EndpointDataService handles. The registry refcounts —
    // other acquirers keep the drain alive; if we were the last, the
    // registry tears the EDS down.
    for (const cnsi of this._edsByCnsi().keys()) {
      this.endpointRegistry.release(cnsi);
    }
    this._edsByCnsi.set(new Map());
    this.destroy();
  }

  /**
   * No-op for signal-native consumers — effects auto-clean via Angular's
   * DestroyRef. Kept on the API surface because legacy callers invoke it
   * explicitly and removing it would be a separate breaking change.
   */
  destroy() { }
}
