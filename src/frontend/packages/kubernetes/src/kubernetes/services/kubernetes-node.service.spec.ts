import { Signal, computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { DashboardDataService } from '@stratosui/core';
import { MetricsDataService } from '../../../../store/src/services/metrics-data.service';
import { KubeNodeDataService } from '../../services/domain-data/kube-node-data.service';
import { KubernetesEndpointService } from './kubernetes-endpoint.service';
import { MetricStatistic } from '../store/kube.types';
import { KubeNodeMetric, KubernetesNodeService } from './kubernetes-node.service';

describe('KubernetesNodeService', () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const nodeSig = signal<{ metadata: { name: string }; status?: unknown } | undefined>(undefined);
  const nodeDataStub = {
    refresh,
    nodeByName: (_g: string, _n: string) => nodeSig as Signal<unknown>,
  };

  // observe() stub: counts how often something still watches its metrics.
  const metricsSrc = signal<unknown>(null);
  let metricsReads = 0;
  const stop = vi.fn();
  const metricsDataStub = {
    observe: vi.fn((_request: unknown, _options: { pollIntervalMs: Signal<number> }) => ({
      metrics: computed(() => { metricsReads++; return metricsSrc(); }),
      stop,
    })),
  };

  let svc: KubernetesNodeService;

  beforeEach(() => {
    vi.clearAllMocks();
    metricsSrc.set(null);
    metricsReads = 0;
    nodeSig.set({ metadata: { name: 'node-a' }, status: { conditions: [] } });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: KubeNodeDataService, useValue: nodeDataStub },
        { provide: MetricsDataService, useValue: metricsDataStub },
        { provide: KubernetesEndpointService, useValue: { kubeGuid: 'k1' } },
        { provide: ActivatedRoute, useValue: { snapshot: { params: { nodeName: 'node-a' } } } },
        KubernetesNodeService,
      ],
    });
    svc = TestBed.inject(KubernetesNodeService);
  });

  it('refreshes the cluster node cache for its endpoint', () => {
    expect(refresh).toHaveBeenCalledWith('k1');
  });

  it('follows the node by name in the node signal', () => {
    expect(svc.node()?.metadata.name).toBe('node-a');
    nodeSig.set(undefined);
    expect(svc.node()).toBeUndefined();
  });

  // SC 2.2.2: the profile's switch stops what updates on its own.
  it('polls a metric every 30 s, and not while polling is off in the profile', () => {
    svc.setupMetricObservable(KubeNodeMetric.CPU, MetricStatistic.MAXIMUM);
    const { pollIntervalMs } = metricsDataStub.observe.mock.calls[0][1];
    expect(pollIntervalMs()).toBe(30000);
    TestBed.inject(DashboardDataService).setPollingEnabled(false);
    expect(pollIntervalMs()).toBe(0);
  });

  it('ends the metric observation and its watch when the caller lets go', () => {
    const { entity$, pollerSub } = svc.setupMetricObservable(KubeNodeMetric.CPU, MetricStatistic.MAXIMUM);
    const values: number[] = [];
    const sub = entity$.subscribe(v => values.push(v));
    metricsSrc.set({ data: { result: [{ value: [0, '7'] }] } });
    TestBed.tick();
    expect(values).toEqual([7]);

    // What the stats card does on destroy (async pipe + pollerSub).
    sub.unsubscribe();
    pollerSub.unsubscribe();
    expect(stop).toHaveBeenCalledTimes(1);

    const reads = metricsReads;
    metricsSrc.set({ data: { result: [{ value: [0, '9'] }] } });
    TestBed.tick();
    expect(metricsReads).toBe(reads);
  });
});
