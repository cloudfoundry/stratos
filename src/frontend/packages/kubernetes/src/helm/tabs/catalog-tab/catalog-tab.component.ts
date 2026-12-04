import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, Signal, WritableSignal, computed, inject, linkedSignal, signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { EndpointsSignalService } from '../../../../../core/src/core/signals/endpoints-signal.service';
import { AppInputDirective, CustomFormFieldComponent } from '../../../../../core/src/shared/components/custom-form-field/custom-form-field.component';
import { DuplicateUrlBannerComponent } from '../../../../../core/src/shared/components/duplicate-url-banner/duplicate-url-banner.component';
import { SignalListComponent, SignalListConfig } from '../../../../../core/src/shared/components/signal-list/signal-list.component';
import { EndpointsDataService } from '../../../../../store/src/public-api';
import { MonocularChart } from '../../../services/endpoint-data/kube-types';
import { HELM_ENDPOINT_TYPE, HELM_HUB_ENDPOINT_TYPE, HELM_REPO_ENDPOINT_TYPE } from '../../helm-entity-factory';
import { MonocularChartsSignalConfigService } from '../../list-types/monocular-charts-signal-config.service';
import { ChartItemComponent } from '../../monocular/chart-item/chart-item.component';

// Signal-native catalog tab. Replaces the legacy MonocularChartsListConfig
// + ngrx pagination pipeline with MonocularChartsSignalConfigService driving
// <app-signal-list>. The per-repo sidebar is preserved and now writes
// the signal-config's `repositoryFilter`.

@Component({
  selector: 'app-catalog-tab',
  templateUrl: './catalog-tab.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    AppInputDirective,
    CustomFormFieldComponent,
    DuplicateUrlBannerComponent,
    SignalListComponent,
    ChartItemComponent,
  ],
})
export class CatalogTabComponent {

  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly endpointsData = inject(EndpointsDataService);
  private readonly endpointsSignals = inject(EndpointsSignalService);
  readonly signalConfig = inject(MonocularChartsSignalConfigService);

  // Sidebar visibility / collapse state — preserved from the legacy
  // component. `hide` is on when there is exactly one helm endpoint and it
  // is not Artifact Hub (no need for repo filtering). `collapsed` is the
  // user-toggle; it starts expanded when Artifact Hub is attached.
  private readonly helmEndpoints = computed(() =>
    this.endpointsData.endpointsList().filter(ep => ep?.cnsi_type === HELM_ENDPOINT_TYPE),
  );
  private readonly hasArtifactHub = computed(() =>
    this.helmEndpoints().some(ep => ep.sub_type === HELM_HUB_ENDPOINT_TYPE),
  );
  readonly hide = computed(() => !this.hasArtifactHub() && this.helmEndpoints().length === 1);
  readonly collapsed = linkedSignal(() => !this.hasArtifactHub());

  // Two-way ngModel target for the sidebar's repo-name search input.
  readonly searchReposValue: WritableSignal<string> = signal('');

  // Connected helm endpoints for the duplicate-URL banner — scoped to helm
  // so it never mentions unrelated CF/k8s duplicates on this page.
  protected readonly connectedHelmEndpoints = computed(() =>
    this.endpointsSignals.connectedEndpoints().filter(ep => ep?.cnsi_type === HELM_ENDPOINT_TYPE),
  );

  readonly listConfig: WritableSignal<SignalListConfig<MonocularChart> | undefined> = signal(undefined);

  // Drives the chart-item card layout: when both Artifact Hub AND a
  // classic helm repo are connected, chart-item shows the source-repo
  // badge to disambiguate. Mirrors the legacy MonocularChartCardComponent
  // ctor so the visuals stay identical.
  readonly artifactHubAndHelmRepoTypes = computed(() =>
    this.hasArtifactHub() && this.helmEndpoints().some(ep => ep.sub_type === HELM_REPO_ENDPOINT_TYPE),
  );

  // Repo-name lists filtered by the sidebar search.
  readonly stratosRepos: Signal<string[]> = computed(() => {
    const q = this.searchReposValue().toLowerCase();
    return this.signalConfig.stratosRepos().filter(n => !q || n.toLowerCase().startsWith(q));
  });
  readonly artifactHubRepos: Signal<string[]> = computed(() => {
    const q = this.searchReposValue().toLowerCase();
    return this.signalConfig.artifactHubRepos().filter(n => !q || n.toLowerCase().startsWith(q));
  });

  // The current selected repo (drives the .font-bold styling on the link).
  get filteredRepo(): string { return this.signalConfig.repositoryFilter(); }

  constructor() {
    this.signalConfig.initialize();
    void this.signalConfig.loadAll();

    // Apply repo filter from the route param if provided.
    const repoFromRoute: string | undefined = this.activatedRoute.snapshot.params?.repo;
    if (repoFromRoute) {
      this.signalConfig.repositoryFilter.set(repoFromRoute);
    }

    this.listConfig.set({
      pagedItems: this.signalConfig.view.pagedItems,
      totalFilteredResults: this.signalConfig.view.totalFilteredResults,
      totalPages: this.signalConfig.view.totalPages,
      pageIndex: this.signalConfig.pageIndex,
      pageSize: this.signalConfig.pageSize,
      isAnyLoading: this.signalConfig.isLoading(),
      errorsByCnsi: signal(new Map()),
      pageSizeOptions: { table: [10, 25, 50, 100], card: [9, 45, 90] },
      columns: [
        {
          header: 'Name', key: 'name',
          sortField: (c: MonocularChart) => (c.name ?? '').toLowerCase(),
          kind: 'link',
          link: (c: MonocularChart) => buildChartRoute(c),
          render: (c: MonocularChart) => c.name,
          widthHint: '20rem',
        },
        {
          header: 'Description', key: 'description',
          sortField: (c: MonocularChart) => (c.attributes?.description ?? '').toLowerCase(),
          kind: 'text',
          render: (c: MonocularChart) => c.attributes?.description ?? '',
        },
        {
          header: 'Repository', key: 'repository',
          sortField: (c: MonocularChart) => (c.attributes?.repo?.name ?? '').toLowerCase(),
          kind: 'text',
          render: (c: MonocularChart) => c.attributes?.repo?.name ?? '',
          widthHint: '14rem',
        },
      ],
      itemName: 'chart',
      getRowKey: (c: MonocularChart) => c.id,
      emptyMessage: 'There are no charts',
      emptyFilterMessage: 'No charts match the current filter',
      loadingMessage: 'Loading charts…',
      nameFilter: this.signalConfig.nameFilter,
      onRefresh: () => this.signalConfig.refresh(),
      onClear: () => this.signalConfig.clearFilters(),
      viewMode: this.signalConfig.viewMode,
      sort: this.signalConfig.sort,
    });
  }

  filterCharts(repoName?: string): void {
    this.signalConfig.repositoryFilter.set(repoName ?? '');
  }
}

// Chart route builder — preserves the legacy `getChartSummaryRoute`
// shape: `/monocular/charts/{monocularEndpointId|stratos}/{repo}/{chart}`.
// The route itself still resolves through the existing chart-details
// component, which is unchanged in wave-2.
function buildChartRoute(c: MonocularChart): string[] {
  const endpointId = c.monocularEndpointId ?? 'stratos';
  const repo = c.attributes?.repo?.name ?? '';
  const name = c.attributes?.name ?? c.name ?? '';
  return ['/monocular/charts', endpointId, repo, name];
}
