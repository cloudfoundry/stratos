import { EffectRef, Injectable, Injector, Signal, WritableSignal, effect, inject, runInInjectionContext, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';

import { ListStateStore, textFilterMatches } from '@stratosui/core';

import { CnsiSpaceQuotasSource } from '../../../services/data-sources/cnsi-space-quotas-source';
import { writeWithJob } from '../../../services/async-jobs/write-with-job';
import { ViewPipeline, SortSpec } from '../../../services/data-sources/view-pipeline';
import { QuotaDataService } from '../../../services/endpoint-data/quota-data.service';
import type { StSpaceQuota } from '../../../services/endpoint-data/stratos-types';

// CF Space Quotas list config — single-CNSI, read-only. Drives the
// per-CF Space Quotas tab on the foundation overview. Each space quota
// is owned by exactly one organization and may be applied to spaces in
// that org. No writes — quota CRUD and apply-to-spaces are platform-
// admin operations not surfaced.
@Injectable({ providedIn: 'root' })
export class CfSpaceQuotasSignalConfigService {
  private readonly http = inject(HttpClient);
  private readonly injector = inject(Injector);
  private readonly quotaData = inject(QuotaDataService);

  private cnsiGuid = '';
  private source?: CnsiSpaceQuotasSource;

  private readonly state = inject(ListStateStore).bind('cf-space-quotas', {
    viewMode: 'card',
    pageSize: [24, 25],
    pageIndex: [0, 0],
    sort: [{ field: 'name', direction: 'asc' }, { field: 'name', direction: 'asc' }],
  });

  readonly filter: WritableSignal<(q: StSpaceQuota) => boolean> = signal(() => true);
  readonly sort = this.state.sort as WritableSignal<SortSpec<StSpaceQuota>>;
  readonly pageSize = this.state.pageSize;
  readonly pageIndex = this.state.pageIndex;
  readonly nameFilter: WritableSignal<string> = signal('');
  readonly viewMode = this.state.viewMode;
  // basePredicate is ANDed with the nameFilter inside the predicate
  // built by initialize(). The org-page tab uses this to restrict the
  // foundation-wide quota list to the active org.
  readonly basePredicate: WritableSignal<(q: StSpaceQuota) => boolean> = signal(() => true);

  private readonly _spaceQuotas: WritableSignal<StSpaceQuota[]> = signal([]);
  readonly spaceQuotas: Signal<StSpaceQuota[]> = this._spaceQuotas.asReadonly();

  private readonly _hasLoadedOnce: WritableSignal<boolean> = signal(false);
  readonly hasLoadedOnce: Signal<boolean> = this._hasLoadedOnce.asReadonly();

  // True while a load / refresh request is in flight. The toolbar's
  // refresh button reads this to drive its spinner — wiring straight to
  // hasLoadedOnce gave a one-shot spinner on initial load only.
  private readonly _loading: WritableSignal<boolean> = signal(false);
  readonly loading: Signal<boolean> = this._loading.asReadonly();

  private readonly _sortExtractors: WritableSignal<Map<string, (row: StSpaceQuota) => unknown>> = signal(new Map());

  view!: ViewPipeline<StSpaceQuota>;

  // Captured so a re-entry (root singleton, but initialize() runs per mount)
  // destroys the prior filter effect instead of stacking one per navigation.
  private filterEffect?: EffectRef;

  initialize(cnsiGuid: string): void {
    // New scope → new data set: drop any page position the previous
    // scope left behind (#5670). Same scope re-entry keeps position.
    this.state.resetPageOnScopeChange(`${cnsiGuid}`);
    this.cnsiGuid = cnsiGuid;
    this.source = new CnsiSpaceQuotasSource(cnsiGuid, this.http);
    this.view = new ViewPipeline<StSpaceQuota>(
      this.spaceQuotas,
      this.filter,
      this.sort,
      this.pageSize,
      this.pageIndex,
      this._sortExtractors.asReadonly(),
    );

    this.filterEffect?.destroy();
    runInInjectionContext(this.injector, () => {
      this.filterEffect = effect(() => {
        const q = this.nameFilter().trim().toLowerCase();
        const base = this.basePredicate();
        this.filter.set((quota: StSpaceQuota) => {
          if (!base(quota)) return false;
          if (!q) return true;
          return textFilterMatches(quota.name ?? '', q);
        });
      });
    });
  }

  async loadAll(): Promise<void> {
    if (!this.source) return;
    this._loading.set(true);
    try {
      await this.source.load();
      this._spaceQuotas.set([...this.source.items()]);
      this._hasLoadedOnce.set(true);
    } finally {
      this._loading.set(false);
    }
  }

  async refresh(): Promise<void> {
    if (!this.source) return;
    this._loading.set(true);
    try {
      await this.source.refresh();
      this._spaceQuotas.set([...this.source.items()]);
      this._hasLoadedOnce.set(true);
    } finally {
      this._loading.set(false);
    }
  }

  // Per-row delete from the Org Space Quotas tab kebab. CF returns 422
  // if any spaces still reference the quota — the consumer side surfaces
  // the error to the snackbar without doing a pre-check here. CF v3
  // quota deletes are async (202 + job): writeWithJob rides the backend's
  // fast-path 200 or polls the handed-off job to terminal, so the
  // refresh below never races a still-running delete.
  async deleteQuota(cnsiGuid: string, quotaGuid: string): Promise<void> {
    await writeWithJob(this.http, this.quotaData.deleteSpaceQuota(cnsiGuid, quotaGuid));
    await this.refresh();
  }

  clearFilters(): void {
    this.nameFilter.set('');
    this.sort.set({ field: 'name', direction: 'asc' });
    this.pageIndex.set(0);
  }

  registerSortExtractor(fieldKey: string, extractor: (row: StSpaceQuota) => unknown): void {
    this._sortExtractors.update(curr => {
      const next = new Map(curr);
      next.set(fieldKey, extractor);
      return next;
    });
  }
}
