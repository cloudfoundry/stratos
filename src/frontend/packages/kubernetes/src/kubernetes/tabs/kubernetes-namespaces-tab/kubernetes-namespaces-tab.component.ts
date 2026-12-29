import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, Injector, WritableSignal, inject, signal } from '@angular/core';

import { ActivatedRoute } from '@angular/router';
import { SignalListComponent, SignalListConfig } from '@stratosui/core';

import { KubernetesEndpointService } from '../../services/kubernetes-endpoint.service';
import { kubernetesNamespacesEntityType } from '../../kubernetes-entity-factory';
import { withResourcePreview } from '../../kubernetes-resource-viewer/kubernetes-resource-viewer.component';
import { KubeNamespace } from '../../../services/endpoint-data/kube-types';
import { kubeListErrorState, reportKubeListErrors } from '../../list-types/kube-list-errors';
import {
  KubernetesNamespacesSignalConfigService,
} from '../../list-types/kubernetes-namespaces/kubernetes-namespaces-signal-config.service';

// Signal-native namespaces tab. Replaces the legacy ngrx-backed
// KubernetesNamespacesListConfigService + KubernetesNamespacesDataSource
// pipeline with a thin column wiring over
// KubernetesNamespacesSignalConfigService. The data path goes
// KubeEndpointDataService → KubeNamespaceDataService → signal-config →
// <app-signal-list>.
//
// Wave-1 scope: name + status + age columns. Pod count column is omitted
// for wave-1 — wave-2 (K-pods) reintroduces it once KubePodDataService
// lands, so this tab doesn't pull pod-fetching weight on every render.
//
// Favorites are also omitted in wave-1; the legacy page exposed a
// favorite star — wave-2 (K-shared-helpers) re-adds it through a
// signal-list favorite binding plumbed via UserFavoriteManager.
@Component({
  selector: 'app-kubernetes-namespaces-tab',
  templateUrl: './kubernetes-namespaces-tab.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [CommonModule, SignalListComponent],
})
export class KubernetesNamespacesTabComponent {
  private readonly kubeEndpointService = inject(KubernetesEndpointService);
  readonly signalConfig = inject(KubernetesNamespacesSignalConfigService);
  private readonly injector = inject(Injector);

  readonly listConfig: WritableSignal<SignalListConfig<KubeNamespace> | undefined> = signal(undefined);

  constructor() {
    const kubeGuid = this.kubeEndpointService.kubeGuid;
    this.signalConfig.initialize(kubeGuid);
    // Links from pod and service lists open this tab filtered to one namespace.
    const name = inject(ActivatedRoute).snapshot.queryParamMap.get('name');
    if (name) {
      this.signalConfig.nameFilter.set(name);
    }
    void this.signalConfig.loadAll();

    const errorState = kubeListErrorState(kubeGuid, this.signalConfig.errors());
    reportKubeListErrors(errorState.errorsByCnsi, this.injector);

    this.listConfig.set(withResourcePreview({
      pagedItems: this.signalConfig.view.pagedItems,
      totalFilteredResults: this.signalConfig.view.totalFilteredResults,
      totalPages: this.signalConfig.view.totalPages,
      pageIndex: this.signalConfig.pageIndex,
      pageSize: this.signalConfig.pageSize,
      isAnyLoading: this.signalConfig.isLoading(),
      ...errorState,
      columns: [
        {
          header: 'Name', key: 'name',
          // sortField is a function so it composes against metadata.name
          // (a nested field) rather than a top-level KubeNamespace key.
          sortField: (n: KubeNamespace) => (n.metadata?.name ?? '').toLowerCase(),
          // A namespace has no page of its own (removed in 2020): the name
          // opens it in the resource preview (withResourcePreview).
          kind: 'text',
          render: (n: KubeNamespace) => n.metadata.name,
          widthHint: '24rem',
        },
        {
          header: 'Status', key: 'status',
          sortField: (n: KubeNamespace) => n.status?.phase ?? '',
          kind: 'text',
          render: (n: KubeNamespace) => n.status?.phase ?? '',
          widthHint: '8rem',
        },
        {
          header: 'Age', key: 'createdAt', align: 'numeric',
          sortField: (n: KubeNamespace) => n.metadata?.creationTimestamp ?? '',
          kind: 'text',
          render: (n: KubeNamespace) => formatAge(n.metadata?.creationTimestamp),
          widthHint: '10rem',
        },
      ],
      itemName: 'namespace',
      getRowKey: (n: KubeNamespace) => `${n.kubeGuid}:${n.metadata.name}`,
      emptyMessage: 'There are no namespaces',
      emptyFilterMessage: 'No namespaces match the current filter',
      loadingMessage: 'Loading namespaces…',
      pageSizeOptions: { table: [10, 25, 50, 100], card: [6, 12, 24, 48, 96] },
      nameFilter: this.signalConfig.nameFilter,
      onRefresh: () => this.signalConfig.refresh(),
      onClear: () => this.signalConfig.clearFilters(),
      viewMode: this.signalConfig.viewMode,
      sort: this.signalConfig.sort,
    }, kubernetesNamespacesEntityType, this.injector));
  }
}

// Lightweight age formatter — same shape as the legacy createKubeAgeColumn
// helper, returning a short human-friendly span. Avoids pulling in moment
// or date-fns just for a list cell.
function formatAge(iso?: string): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 8) return `${weeks}w`;
  const months = Math.floor(days / 30);
  if (months < 24) return `${months}mo`;
  return `${Math.floor(days / 365)}y`;
}
