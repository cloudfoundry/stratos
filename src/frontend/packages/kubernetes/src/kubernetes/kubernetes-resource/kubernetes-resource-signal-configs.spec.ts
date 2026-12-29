import { ApplicationRef, Injector, signal } from '@angular/core';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';

import { HttpTestingController } from '@angular/common/http/testing';
import { EndpointErrorEventsService } from '@stratosui/store';

import { KubeEndpointDataRegistry } from '../../services/endpoint-data/kube-endpoint-data.registry';
import { KubeJobDataService } from '../../services/domain-data/kube-generic-resource-data.services';
import { KubeNamespaceDataService } from '../../services/domain-data/kube-namespace-data.service';
import { KubePodDataService } from '../../services/domain-data/kube-pod-data.service';
import { KubeServiceDataService } from '../../services/domain-data/kube-service-data.service';
import {
  buildClusterRolesSignalConfig,
  buildConfigMapsSignalConfig,
  buildDeploymentsSignalConfig,
  buildJobsSignalConfig,
  buildNamespacesSignalConfig,
  buildPersistentVolumeClaimsSignalConfig,
  buildPersistentVolumesSignalConfig,
  buildPodsSignalConfig,
  buildReplicaSetsSignalConfig,
  buildRolesSignalConfig,
  buildSecretsSignalConfig,
  buildServiceAccountsSignalConfig,
  buildServicesSignalConfig,
  buildStatefulSetsSignalConfig,
  buildStorageClassesSignalConfig,
} from './kubernetes-resource-signal-configs';

describe('kubernetes-resource-signal-configs — workload mode', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        KubeEndpointDataRegistry,
        KubeJobDataService,
        KubePodDataService,
        KubeServiceDataService,
      ],
    });
  });

  it('pod factory in workload mode reads podsInWorkload and omits onRefresh', () => {
    const pod = TestBed.inject(KubePodDataService);
    pod.setWorkloadPods('cnsi-1', 'ns-a', 'rel-x', [{ metadata: { name: 'p1' } } as any]);
    const injector = TestBed.inject(Injector);
    const ctx = {
      kubeGuid: 'cnsi-1',
      selectedNamespace: signal(undefined).asReadonly(),
      isWorkloadView: true,
      workloadNamespace: 'ns-a',
      workloadTitle: 'rel-x',
    };
    const cfg = buildPodsSignalConfig(ctx as any, injector);
    expect(cfg.totalFilteredResults()).toBe(1);
    expect(cfg.onRefresh).toBeUndefined();
  });

  it('pod factory in non-workload mode still has onRefresh defined', () => {
    const injector = TestBed.inject(Injector);
    const ctx = {
      kubeGuid: 'cnsi-1',
      selectedNamespace: signal(undefined).asReadonly(),
      isWorkloadView: false,
    };
    const cfg = buildPodsSignalConfig(ctx as any, injector);
    expect(cfg.onRefresh).toBeDefined();
  });

  it('service factory in workload mode reads servicesInWorkload and omits onRefresh', () => {
    const svc = TestBed.inject(KubeServiceDataService);
    svc.setWorkloadServices('cnsi-1', 'ns-a', 'rel-x', [{ metadata: { name: 's1' } } as any]);
    const injector = TestBed.inject(Injector);
    const ctx = {
      kubeGuid: 'cnsi-1',
      selectedNamespace: signal(undefined).asReadonly(),
      isWorkloadView: true,
      workloadNamespace: 'ns-a',
      workloadTitle: 'rel-x',
    };
    const cfg = buildServicesSignalConfig(ctx as any, injector);
    expect(cfg.totalFilteredResults()).toBe(1);
    expect(cfg.onRefresh).toBeUndefined();
  });

  it('service factory in non-workload mode still has onRefresh defined', () => {
    const injector = TestBed.inject(Injector);
    const ctx = {
      kubeGuid: 'cnsi-1',
      selectedNamespace: signal(undefined).asReadonly(),
      isWorkloadView: false,
    };
    const cfg = buildServicesSignalConfig(ctx as any, injector);
    expect(cfg.onRefresh).toBeDefined();
  });

  it('jobs factory in workload mode reads itemsInWorkload and omits onRefresh', () => {
    const jobs = TestBed.inject(KubeJobDataService);
    jobs.setWorkloadItems('cnsi-1', 'ns-a', 'rel-x', [{ metadata: { name: 'j1' } } as any]);
    const injector = TestBed.inject(Injector);
    const ctx = {
      kubeGuid: 'cnsi-1', selectedNamespace: signal(undefined).asReadonly(),
      isWorkloadView: true, workloadNamespace: 'ns-a', workloadTitle: 'rel-x',
    };
    const cfg = buildJobsSignalConfig(ctx as any, injector);
    expect(cfg.totalFilteredResults()).toBe(1);
    expect(cfg.onRefresh).toBeUndefined();
  });
});

// A failed load must give the list its failed-load state (with Retry)
// and the endpoint's reason, not an empty list.
describe('kubernetes-resource-signal-configs — load failures', () => {
  const unreachable = (guid: string) => ({
    [guid]: { error: { statusCode: 500, status: 'Error proxying request' }, errorResponse: 'dial tcp: i/o timeout' },
  });
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        KubeEndpointDataRegistry,
        KubeJobDataService,
        KubeNamespaceDataService,
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  const ctxFor = (kubeGuid: string, isWorkloadView = false) => ({
    kubeGuid,
    selectedNamespace: signal(undefined).asReadonly(),
    isWorkloadView,
    workloadNamespace: 'ns-a',
    workloadTitle: 'rel-x',
  });

  it('generic resource list shows its endpoint\'s failure and reason, not another endpoint\'s', async () => {
    const injector = TestBed.inject(Injector);
    const cfgA = buildJobsSignalConfig(ctxFor('kube-a') as any, injector);
    const cfgB = buildJobsSignalConfig(ctxFor('kube-b') as any, injector);

    const load = TestBed.inject(KubeJobDataService).refresh({ kubeGuid: 'kube-a' });
    httpMock.expectOne('/pp/v1/proxy/apis/batch/v1/jobs?limit=500').flush(unreachable('kube-a'));
    await load;

    expect(cfgA.totalFilteredResults()).toBe(0);
    expect([...cfgA.errorsByCnsi().keys()]).toEqual(['kube-a']);
    expect(cfgA.errorDetail?.()).toBe('Error proxying request: dial tcp: i/o timeout');
    expect(cfgA.onRefresh).toBeDefined();
    expect(cfgB.errorsByCnsi().size).toBe(0);
    expect(cfgB.errorDetail?.()).toBeUndefined();
  });

  // Like CF list pages, a failure feeds the endpoint error history behind
  // the page-header error banner and /errors/:endpointId.
  it('records the list\'s failure in the endpoint error history', async () => {
    buildJobsSignalConfig(ctxFor('kube-a') as any, TestBed.inject(Injector));
    const load = TestBed.inject(KubeJobDataService).refresh({ kubeGuid: 'kube-a' });
    httpMock.expectOne('/pp/v1/proxy/apis/batch/v1/jobs?limit=500').flush(unreachable('kube-a'));
    await load;
    TestBed.tick();

    expect(TestBed.inject(EndpointErrorEventsService).errorsForEndpoint('kube-a')()).toEqual([
      expect.objectContaining({ eventCode: '500', message: 'Error proxying request: dial tcp: i/o timeout' }),
    ]);
  });

  it('workload view, which has no Retry, does not show REST load failures', async () => {
    const injector = TestBed.inject(Injector);
    const cfg = buildJobsSignalConfig(ctxFor('kube-a', true) as any, injector);

    const load = TestBed.inject(KubeJobDataService).refresh({ kubeGuid: 'kube-a' });
    httpMock.expectOne('/pp/v1/proxy/apis/batch/v1/jobs?limit=500').flush(unreachable('kube-a'));
    await load;

    expect(cfg.errorsByCnsi().size).toBe(0);
  });

  it('a list shows only the failure of the scope it shows', async () => {
    const injector = TestBed.inject(Injector);
    const selected = signal<string | undefined>(undefined);
    const cfg = buildJobsSignalConfig(
      { kubeGuid: 'kube-a', selectedNamespace: selected.asReadonly(), isWorkloadView: false } as any, injector);
    const jobs = TestBed.inject(KubeJobDataService);

    const load = jobs.refresh({ kubeGuid: 'kube-a' });
    httpMock.expectOne('/pp/v1/proxy/apis/batch/v1/jobs?limit=500').flush(unreachable('kube-a'));
    await load;
    expect(cfg.errorsByCnsi().size).toBe(1);

    // The namespace view loads its own list fine: the cluster failure is not its.
    selected.set('ns-a');
    TestBed.tick();
    httpMock.expectOne('/pp/v1/proxy/apis/batch/v1/namespaces/ns-a/jobs?limit=500')
      .flush({ 'kube-a': { items: [] } });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(cfg.errorsByCnsi().size).toBe(0);

    selected.set(undefined);
    expect(cfg.errorsByCnsi().size).toBe(1);
  });

  it('namespaces list shows the failure of the namespace load it lists', async () => {
    const injector = TestBed.inject(Injector);
    const cfg = buildNamespacesSignalConfig(ctxFor('kube-a') as any, injector);

    const load = TestBed.inject(KubeNamespaceDataService).refresh({ kubeGuid: 'kube-a' });
    httpMock.expectOne('/pp/v1/proxy/api/v1/namespaces?limit=500').flush(unreachable('kube-a'));
    await load;

    expect([...cfg.errorsByCnsi().keys()]).toEqual(['kube-a']);
    expect(cfg.errorDetail?.()).toBe('Error proxying request: dial tcp: i/o timeout');
  });
});

// Picking a namespace in the dropdown must list that namespace's
// resources, as the Pods list does, not an empty list.
describe('kubernetes-resource-signal-configs — namespace selection', () => {
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        KubeEndpointDataRegistry,
        KubeJobDataService,
        KubeServiceDataService,
        KubePodDataService,
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  const jobsIn = (ns: string) => `/pp/v1/proxy/apis/batch/v1/namespaces/${ns}/jobs?limit=500`;
  const servicesIn = (ns: string) => `/pp/v1/proxy/api/v1/namespaces/${ns}/services?limit=500`;
  const one = (name: string, namespace: string) => ({ 'kube-a': { items: [{ metadata: { name, namespace } }] } });

  it('generic resource list loads the selected namespace, and Retry reloads it', async () => {
    const selected = signal<string | undefined>('ns-a');
    const cfg = buildJobsSignalConfig(
      { kubeGuid: 'kube-a', selectedNamespace: selected.asReadonly(), isWorkloadView: false } as any,
      TestBed.inject(Injector),
    );
    TestBed.tick();
    httpMock.expectOne(jobsIn('ns-a')).flush(one('job-1', 'ns-a'));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(cfg.pagedItems().map(j => j.metadata.name)).toEqual(['job-1']);

    selected.set('ns-b');
    TestBed.tick();
    httpMock.expectOne(jobsIn('ns-b')).flush(one('job-2', 'ns-b'));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(cfg.pagedItems().map(j => j.metadata.name)).toEqual(['job-2']);

    const retry = cfg.onRefresh!();
    httpMock.expectOne(jobsIn('ns-b')).flush(one('job-3', 'ns-b'));
    await retry;
    expect(cfg.pagedItems().map(j => j.metadata.name)).toEqual(['job-3']);
  });

  it('services list loads the selected namespace, and Retry reloads it', async () => {
    const cfg = buildServicesSignalConfig(
      { kubeGuid: 'kube-a', selectedNamespace: signal<string | undefined>('ns-a').asReadonly(), isWorkloadView: false } as any,
      TestBed.inject(Injector),
    );
    TestBed.tick();
    httpMock.expectOne(servicesIn('ns-a')).flush(one('svc-1', 'ns-a'));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(cfg.pagedItems().map(s => s.metadata.name)).toEqual(['svc-1']);

    const retry = cfg.onRefresh!();
    httpMock.expectOne(servicesIn('ns-a')).flush(one('svc-2', 'ns-a'));
    await retry;
    expect(cfg.pagedItems().map(s => s.metadata.name)).toEqual(['svc-2']);
  });

  it('pods Retry reloads the selected namespace, not the whole cluster', async () => {
    const cfg = buildPodsSignalConfig(
      { kubeGuid: 'kube-a', selectedNamespace: signal<string | undefined>('ns-a').asReadonly(), isWorkloadView: false } as any,
      TestBed.inject(Injector),
    );
    const podsIn = '/pp/v1/proxy/api/v1/namespaces/ns-a/pods?limit=500';
    cfg.pagedItems();
    httpMock.expectOne(podsIn).flush(one('pod-1', 'ns-a'));

    const retry = cfg.onRefresh!();
    httpMock.expectOne(podsIn).flush(one('pod-2', 'ns-a'));
    await retry;
    expect(cfg.pagedItems().map(p => p.metadata.name)).toEqual(['pod-2']);
  });

  it('does not fetch a namespace for "all namespaces" or a workload view', () => {
    buildJobsSignalConfig(
      { kubeGuid: 'kube-a', selectedNamespace: signal(undefined).asReadonly(), isWorkloadView: false } as any,
      TestBed.inject(Injector),
    );
    buildJobsSignalConfig(
      { kubeGuid: 'kube-a', selectedNamespace: signal('ns-a').asReadonly(), isWorkloadView: true,
        workloadNamespace: 'ns-a', workloadTitle: 'rel' } as any,
      TestBed.inject(Injector),
    );
    TestBed.tick();
    httpMock.expectNone(() => true);
  });
});

// While a list's load is on the wire the list shows its loading state,
// not a flash of "There are no ...".
describe('kubernetes-resource-signal-configs — loading', () => {
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        KubeEndpointDataRegistry,
        KubeJobDataService,
        KubeServiceDataService,
        KubePodDataService,
        KubeNamespaceDataService,
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  const ctx = (namespace?: string) =>
    ({ kubeGuid: 'kube-a', selectedNamespace: signal(namespace).asReadonly(), isWorkloadView: false }) as any;
  const empty = { 'kube-a': { items: [] } };

  it('generic resource list is loading while its scope loads', async () => {
    const cfg = buildJobsSignalConfig(ctx(), TestBed.inject(Injector));
    expect(cfg.isAnyLoading()).toBe(false);
    const load = TestBed.inject(KubeJobDataService).refresh({ kubeGuid: 'kube-a' });
    expect(cfg.isAnyLoading()).toBe(true);
    httpMock.expectOne('/pp/v1/proxy/apis/batch/v1/jobs?limit=500').flush(empty);
    await load;
    expect(cfg.isAnyLoading()).toBe(false);
  });

  it('generic resource list ignores another scope\'s load', () => {
    const cfg = buildJobsSignalConfig(ctx(), TestBed.inject(Injector));
    void TestBed.inject(KubeJobDataService).refresh({ kubeGuid: 'kube-a', namespace: 'ns-a' });
    expect(cfg.isAnyLoading()).toBe(false);
    httpMock.match(() => true);
  });

  it('services list is loading while its scope loads', async () => {
    const cfg = buildServicesSignalConfig(ctx(), TestBed.inject(Injector));
    const load = TestBed.inject(KubeServiceDataService).refresh({ kubeGuid: 'kube-a' });
    expect(cfg.isAnyLoading()).toBe(true);
    httpMock.expectOne('/pp/v1/proxy/api/v1/services?limit=500').flush(empty);
    httpMock.expectOne('/pp/v1/proxy/api/v1/endpoints?limit=500').flush(empty);
    await load;
    expect(cfg.isAnyLoading()).toBe(false);
  });

  it('pods list is loading while its scope loads', async () => {
    const cfg = buildPodsSignalConfig(ctx(), TestBed.inject(Injector));
    cfg.pagedItems();
    expect(cfg.isAnyLoading()).toBe(true);
    httpMock.expectOne('/pp/v1/proxy/api/v1/pods?limit=500').flush(empty);
    await TestBed.inject(ApplicationRef).whenStable();
    expect(cfg.isAnyLoading()).toBe(false);
  });

  it('namespaces list is loading while the namespace list loads', async () => {
    const cfg = buildNamespacesSignalConfig(ctx(), TestBed.inject(Injector));
    const load = TestBed.inject(KubeNamespaceDataService).refresh({ kubeGuid: 'kube-a' });
    expect(cfg.isAnyLoading()).toBe(true);
    httpMock.expectOne('/pp/v1/proxy/api/v1/namespaces?limit=500').flush(empty);
    await load;
    expect(cfg.isAnyLoading()).toBe(false);
  });
});

// A namespace has no page of its own (the detail page was removed in 2020);
// the Namespaces tab filtered to it is the namespace's place now.
describe('kubernetes-resource-signal-configs — namespace links', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        KubeEndpointDataRegistry,
        KubeNamespaceDataService,
        KubePodDataService,
        KubeServiceDataService,
        KubeJobDataService,
      ],
    });
  });

  const ctx = { kubeGuid: 'cnsi-1', selectedNamespace: signal(undefined).asReadonly(), isWorkloadView: false };
  const column = (cfg: { columns: readonly any[] }, key: string) => cfg.columns.find(c => c.key === key);

  it('lines up the columns with counts and amounts', () => {
    const numeric = Object.fromEntries(Object.entries({
      buildPodsSignalConfig, buildServicesSignalConfig, buildNamespacesSignalConfig, buildConfigMapsSignalConfig, buildSecretsSignalConfig,
      buildDeploymentsSignalConfig, buildReplicaSetsSignalConfig, buildStatefulSetsSignalConfig, buildPersistentVolumesSignalConfig,
      buildPersistentVolumeClaimsSignalConfig, buildStorageClassesSignalConfig, buildJobsSignalConfig, buildRolesSignalConfig,
      buildClusterRolesSignalConfig, buildServiceAccountsSignalConfig,
    }).map(([name, build]) => [
      name.replace(/^build|SignalConfig$/g, ''),
      build(ctx as any, TestBed.inject(Injector)).columns.filter((c: any) => c.align === 'numeric').map((c: any) => c.header),
    ]).filter(([, headers]) => headers.length > 0));
    expect(numeric).toEqual({
      Pods: ['Restarts', 'Age'], Services: ['Age'], Namespaces: ['Age'], ConfigMaps: ['Data Keys', 'Age'], Secrets: ['Data Keys', 'Age'],
      Deployments: ['Ready', 'Available', 'Age'], ReplicaSets: ['Desired', 'Current', 'Ready', 'Age'], StatefulSets: ['Ready', 'Age'],
      PersistentVolumes: ['Capacity', 'Age'], PersistentVolumeClaims: ['Capacity', 'Age'], StorageClasses: ['Age'], Jobs: ['Completions', 'Duration', 'Age'],
      Roles: ['Rules', 'Age'], ClusterRoles: ['Rules', 'Age'], ServiceAccounts: ['Secrets', 'Age'],
    });
  });

  // Config maps, secrets, deployments and the other generic lists share
  // one Namespace column.
  it('a job\'s namespace opens the Namespaces tab filtered to it', () => {
    const col = column(buildJobsSignalConfig(ctx as any, TestBed.inject(Injector)), 'namespace');
    const job = { kubeGuid: 'cnsi-1', metadata: { kubeId: 'cnsi-1', name: 'j1', namespace: 'ns-c' } };
    expect(col.link(job)).toEqual(['/kubernetes', 'cnsi-1', 'namespaces']);
    expect(col.linkQueryParams(job)).toEqual({ name: 'ns-c' });
  });

  it('a pod\'s namespace opens the Namespaces tab filtered to it', () => {
    const col = column(buildPodsSignalConfig(ctx as any, TestBed.inject(Injector)), 'namespace');
    const pod = { kubeGuid: 'cnsi-1', metadata: { kubeId: 'cnsi-1', name: 'p1', namespace: 'ns-a' } };
    expect(col.link(pod)).toEqual(['/kubernetes', 'cnsi-1', 'namespaces']);
    expect(col.linkQueryParams(pod)).toEqual({ name: 'ns-a' });
  });

  it('a service\'s namespace opens the Namespaces tab filtered to it', () => {
    const col = column(buildServicesSignalConfig(ctx as any, TestBed.inject(Injector)), 'namespace');
    const svc = { kubeGuid: 'cnsi-1', metadata: { kubeId: 'cnsi-1', name: 's1', namespace: 'ns-b' } };
    expect(col.link(svc)).toEqual(['/kubernetes', 'cnsi-1', 'namespaces']);
    expect(col.linkQueryParams(svc)).toEqual({ name: 'ns-b' });
  });

  it('a namespace list shows names as text, not links to a missing page', () => {
    const col = column(buildNamespacesSignalConfig(ctx as any, TestBed.inject(Injector)), 'name');
    expect(col.kind).not.toBe('link');
    expect(col.link).toBeUndefined();
  });
});
