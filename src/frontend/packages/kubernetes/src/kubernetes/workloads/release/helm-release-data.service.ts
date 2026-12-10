import { HttpClient } from '@angular/common/http';
import { Injectable, Signal, WritableSignal, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { LatestCall } from '@stratosui/store';

import { KubeEndpointEviction } from '../../../services/endpoint-data/kube-endpoint-eviction';
import { HelmRelease, HelmReleaseGraph, HelmReleaseResources, HelmReleaseRevision } from '../workload.types';

// One entry of the history answer: Helm's own release record.
interface HelmHistoryEntry {
  version: number;
  info?: Omit<HelmReleaseRevision, 'revision'>;
  chart?: { metadata?: unknown };
}

// Signal-native data surface for the single helm-release detail page.
// Replaces the `workloadsEntityCatalog.{release,graph,resource,history}`
// ngrx entity-catalog reads that `HelmReleaseHelperService` consumed via
// `getEntityService`/`getEntityMonitor`.
//
// Keyed by the release guid (`${endpoint}:${namespace}:${name}`) so a page
// instance reads exactly the surfaces the socket service writes for it.
//
//   - Release detail: GET /pp/v1/helm/releases/{endpoint}/{ns}/{name}
//   - Release history: GET /pp/v1/helm/releases/{endpoint}/{ns}/{name}/history
//   - Graph + resources arrive over the helm-release status websocket
//     (see HelmReleaseSocketService) — written via setGraph/setResources.
@Injectable({ providedIn: 'root' })
export class HelmReleaseDataService {
  private readonly http = inject(HttpClient);

  private readonly _detail = new Map<string, WritableSignal<HelmRelease | undefined>>();
  private readonly _detailLoading = new Map<string, WritableSignal<boolean>>();
  private readonly _history = new Map<string, WritableSignal<HelmReleaseRevision[] | undefined>>();
  private readonly _graph = new Map<string, WritableSignal<HelmReleaseGraph | undefined>>();
  private readonly _resources = new Map<string, WritableSignal<HelmReleaseResources | undefined>>();

  constructor() {
    inject(KubeEndpointEviction).register(kubeGuid => this.evictEndpoint(kubeGuid));
  }

  // Blank rather than delete, so a page holding these signals keeps a
  // live identity and sees the reconnect's writes.
  private evictEndpoint(kubeGuid: string): void {
    for (const map of [this._detail, this._history, this._graph, this._resources]) {
      map.forEach((s: WritableSignal<unknown>, key) => {
        if (key.startsWith(`${kubeGuid}:`)) s.set(undefined);
      });
    }
  }

  private guid(endpoint: string, namespace: string, name: string): string {
    return `${endpoint}:${namespace}:${name}`;
  }

  private sig<T>(map: Map<string, WritableSignal<T>>, key: string, init: T): WritableSignal<T> {
    let s = map.get(key);
    if (!s) {
      s = signal<T>(init);
      map.set(key, s);
    }
    return s;
  }

  // --- Read API (stable signal identity per guid) ---

  releaseDetail(guid: string): Signal<HelmRelease | undefined> {
    return this.sig(this._detail, guid, undefined).asReadonly();
  }

  isFetchingDetail(guid: string): Signal<boolean> {
    return this.sig(this._detailLoading, guid, false).asReadonly();
  }

  history(guid: string): Signal<HelmReleaseRevision[] | undefined> {
    return this.sig(this._history, guid, undefined).asReadonly();
  }

  graph(guid: string): Signal<HelmReleaseGraph | undefined> {
    return this.sig(this._graph, guid, undefined).asReadonly();
  }

  resources(guid: string): Signal<HelmReleaseResources | undefined> {
    return this.sig(this._resources, guid, undefined).asReadonly();
  }

  // --- Socket-fed writes ---

  setGraph(guid: string, graph: HelmReleaseGraph): void {
    this.sig(this._graph, guid, undefined).set(graph);
  }

  setResources(guid: string, resources: HelmReleaseResources): void {
    this.sig(this._resources, guid, undefined).set(resources);
  }

  // --- REST loads ---

  // A reload after an upgrade or rollback keeps only the newest response
  // of each release's detail and history (see LatestCall).
  private readonly latest = new LatestCall();

  async loadReleaseDetail(endpoint: string, namespace: string, name: string): Promise<void> {
    const key = this.guid(endpoint, namespace, name);
    const loading = this.sig(this._detailLoading, key, false);
    const call = this.latest.begin(`detail:${key}`);
    loading.set(true);
    let detail: HelmRelease | undefined;
    try {
      detail = await firstValueFrom(
        this.http.get<HelmRelease>(`/pp/v1/helm/releases/${endpoint}/${namespace}/${name}`),
      );
    } catch {
      // Blank, not delete (see evictEndpoint): a failed reload, e.g. a 403
      // after reconnecting with narrower credentials, must not keep showing
      // the release fetched before. The page renders the tristate empty.
      detail = undefined;
    }
    if (this.latest.isLatest(call, `detail:${key}`)) {
      this.sig(this._detail, key, undefined).set(detail);
      loading.set(false);
    }
  }

  async loadHistory(endpoint: string, namespace: string, name: string): Promise<void> {
    const key = this.guid(endpoint, namespace, name);
    const call = this.latest.begin(`history:${key}`);
    let revisions: HelmReleaseRevision[] | undefined;
    try {
      const resp = await firstValueFrom(
        this.http.get<HelmHistoryEntry[]>(
          `/pp/v1/helm/releases/${endpoint}/${namespace}/${name}/history`,
        ),
      );
      revisions = resp.map(entry => ({
        ...entry.info, revision: entry.version, chart: entry.chart?.metadata,
      } as HelmReleaseRevision));
    } catch {
      // Blank on error, as for the detail: never keep an earlier history.
      revisions = undefined;
    }
    if (this.latest.isLatest(call, `history:${key}`)) {
      this.sig(this._history, key, undefined).set(revisions);
    }
  }
}
