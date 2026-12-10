import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TailwindSnackBarService } from '../../../../core/src/shared/services/tailwind-snackbar.service';
import { KubeEndpointEviction } from './kube-endpoint-eviction';
import { KubeHelmDataService } from './kube-helm-data.service';
import { HelmInstallPayload, HelmUpgradePayload } from './kube-types';

const RELEASES_URL = '/pp/v1/helm/releases';
const CHARTS_URL = '/pp/v1/chartsvc/v1/charts';

// Lets the pending promise callbacks run.
const settle = () => new Promise<void>(resolve => setTimeout(resolve));

describe('KubeHelmDataService', () => {
  let svc: KubeHelmDataService;
  let httpMock: HttpTestingController;
  let snackbarCalls: { kind: 'open' | 'error'; message: string }[];

  beforeEach(() => {
    snackbarCalls = [];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        KubeHelmDataService,
        {
          provide: TailwindSnackBarService,
          useValue: {
            open: (message: string) => { snackbarCalls.push({ kind: 'open', message }); return {} as any; },
            error: (message: string) => { snackbarCalls.push({ kind: 'error', message }); return {} as any; },
          },
        },
      ],
    });
    svc = TestBed.inject(KubeHelmDataService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('starts with empty signals and zero loading flags', () => {
    expect(svc.allReleases()()).toEqual([]);
    expect(svc.monocularCharts()()).toEqual([]);
    expect(svc.isLoadingReleases()()).toBe(false);
    expect(svc.isLoadingCharts()()).toBe(false);
    expect(svc.errors()()).toEqual([]);
  });

  it('loadReleases populates the releases signal across endpoints', async () => {
    const promise = svc.loadReleases();
    httpMock.expectOne(RELEASES_URL).flush({
      'kube-1': [
        { name: 'rel-a', namespace: 'ns1', info: { status: 'deployed', last_deployed: { seconds: 100, nanos: 0 } }, chart: { metadata: { version: '1.0.0' } } },
      ],
      'kube-2': [
        { name: 'rel-b', namespace: 'ns2', info: { status: 'failed', last_deployed: { seconds: 200, nanos: 0 } }, chart: { metadata: { version: '2.0.0' } } },
      ],
    });
    await promise;
    const all = svc.allReleases()();
    expect(all).toHaveLength(2);
    expect(all.map(r => r.guid).sort()).toEqual(['kube-1:ns1:rel-a', 'kube-2:ns2:rel-b']);
    expect(all[0].lastDeployed instanceof Date).toBe(true);
  });

  it('releasesForEndpoint filters by endpoint', async () => {
    const promise = svc.loadReleases();
    httpMock.expectOne(RELEASES_URL).flush({
      'kube-1': [
        { name: 'rel-a', namespace: 'ns1', info: { status: 'deployed' }, chart: { metadata: {} } },
        { name: 'rel-c', namespace: 'ns3', info: { status: 'deployed' }, chart: { metadata: {} } },
      ],
      'kube-2': [
        { name: 'rel-b', namespace: 'ns2', info: { status: 'failed' }, chart: { metadata: {} } },
      ],
    });
    await promise;
    expect(svc.releasesForEndpoint('kube-1')()).toHaveLength(2);
    expect(svc.releasesForEndpoint('kube-2')()).toHaveLength(1);
    expect(svc.releasesForEndpoint('kube-3')()).toHaveLength(0);
  });

  it('loadCharts populates the charts signal and promotes name', async () => {
    const promise = svc.loadCharts();
    httpMock.expectOne(CHARTS_URL).flush({
      data: [
        { id: 'c1', attributes: { name: 'nginx', repo: { name: 'bitnami' } } },
      ],
    });
    await promise;
    expect(svc.monocularCharts()()).toHaveLength(1);
    expect(svc.monocularCharts()()[0].name).toBe('nginx');
  });

  it('install posts payload then refetches releases', async () => {
    const payload: HelmInstallPayload = {
      endpoint: 'kube-1',
      releaseName: 'rel-x',
      releaseNamespace: 'ns1',
      values: '{}',
      chart: { name: 'nginx', repo: 'bitnami', version: '1.0.0' },
      monocularEndpoint: null,
      chartUrl: 'http://example/nginx-1.0.0.tgz',
    };
    const promise = svc.install(payload);
    const installReq = httpMock.expectOne('/pp/v1/helm/install');
    expect(installReq.request.method).toBe('POST');
    expect(installReq.request.body).toEqual(payload);
    installReq.flush(null);
    await Promise.resolve();
    httpMock.expectOne(RELEASES_URL).flush({});
    await promise;
  });

  // A Helm handler's own error on the wire (jetstream api/jetstream_error.go).
  it('install fails with Jetstream\'s reason', async () => {
    const promise = svc.install({
      endpoint: 'kube-1',
      releaseName: 'rel-x',
      releaseNamespace: 'ns1',
      values: '{}',
      chart: { name: 'nginx', repo: 'bitnami', version: '1.0.0' },
      monocularEndpoint: null,
      chartUrl: 'http://example/nginx-1.0.0.tgz',
    });
    httpMock.expectOne('/pp/v1/helm/install').flush(
      {
        error: { statusCode: 400, status: 'Bad Request', message: 'A Release with that name already exists', method: 'POST' },
        errorResponse: { method: '' },
      },
      { status: 400, statusText: 'Bad Request' },
    );
    await expect(promise).rejects.toThrow(/^Failed to install helm chart: A Release with that name already exists$/);
  });

  it('upgrade posts to the release URL then refetches', async () => {
    const payload: HelmUpgradePayload = {
      values: '{}',
      chart: { name: 'nginx', repo: 'bitnami', version: '2.0.0' },
      monocularEndpoint: null,
      chartUrl: 'http://example/nginx-2.0.0.tgz',
    };
    const promise = svc.upgrade('kube-1', 'ns1', 'rel-a', payload);
    const upReq = httpMock.expectOne('/pp/v1/helm/releases/kube-1/ns1/rel-a');
    expect(upReq.request.method).toBe('POST');
    upReq.flush(null);
    await Promise.resolve();
    httpMock.expectOne(RELEASES_URL).flush({});
    await promise;
  });

  it('delete fires DELETE then refetches', async () => {
    const promise = svc.delete('kube-1', 'ns1', 'rel-a');
    const delReq = httpMock.expectOne('/pp/v1/helm/releases/kube-1/ns1/rel-a');
    expect(delReq.request.method).toBe('DELETE');
    delReq.flush(null);
    await Promise.resolve();
    httpMock.expectOne(RELEASES_URL).flush({});
    await promise;
  });

  // The releases request spans every connected cluster and answers with the
  // slowest, so a write must not wait for it.
  describe('a write is done once the server accepts it, before the releases reload', () => {
    const install: HelmInstallPayload = {
      endpoint: 'kube-1',
      releaseName: 'rel-a',
      releaseNamespace: 'ns1',
      values: '{}',
      chart: { name: 'nginx', repo: 'bitnami', version: '1.0.0' },
      monocularEndpoint: null,
      chartUrl: 'http://example/nginx-1.0.0.tgz',
    };
    const upgrade: HelmUpgradePayload = {
      values: '{}',
      chart: { name: 'nginx', repo: 'bitnami', version: '2.0.0' },
      monocularEndpoint: null,
      chartUrl: 'http://example/nginx-2.0.0.tgz',
    };

    it.each([
      ['install', '/pp/v1/helm/install', () => svc.install(install)],
      ['upgrade', '/pp/v1/helm/releases/kube-1/ns1/rel-a', () => svc.upgrade('kube-1', 'ns1', 'rel-a', upgrade)],
      ['delete', '/pp/v1/helm/releases/kube-1/ns1/rel-a', () => svc.delete('kube-1', 'ns1', 'rel-a')],
    ] as const)('%s', async (_name, url, write) => {
      let done = false;
      const promise = write().then(() => { done = true; });
      httpMock.expectOne(url).flush(null);
      await settle();
      const reload = httpMock.expectOne(RELEASES_URL);
      const doneBeforeReload = done;
      reload.flush({});
      await promise;

      expect(doneBeforeReload).toBe(true);
    });
  });

  describe('a releases reload asked for while one runs replaces it', () => {
    const listed = { 'kube-1': [{ name: 'rel-a', namespace: 'ns1', info: { status: 'deployed' }, chart: { metadata: {} } }] };

    // Deletes rel-a while a list read before the delete is on the wire;
    // returns that older request and the reload the delete asked for.
    async function deleteDuringLoad() {
      const older = svc.loadReleases();
      const olderReq = httpMock.expectOne(RELEASES_URL);
      const deleted = svc.delete('kube-1', 'ns1', 'rel-a');
      httpMock.expectOne('/pp/v1/helm/releases/kube-1/ns1/rel-a').flush(null);
      await settle();
      const reloads = httpMock.match(RELEASES_URL);
      return { older, olderReq, deleted, reloads };
    }

    it('keeps a deleted release out when the older list arrives last', async () => {
      const { older, olderReq, deleted, reloads } = await deleteDuringLoad();
      reloads.forEach(r => r.flush({}));
      olderReq.flush(listed);
      await Promise.all([older, deleted]);

      expect(reloads).toHaveLength(1);
      expect(svc.allReleases()()).toEqual([]);
    });

    it('stays loading until the newer list arrives', async () => {
      const { older, olderReq, deleted, reloads } = await deleteDuringLoad();
      olderReq.flush(listed);
      await older;
      expect(svc.isLoadingReleases()()).toBe(true);
      expect(svc.allReleases()()).toEqual([]);

      reloads.forEach(r => r.flush({}));
      await deleted;
      await settle();
      expect(svc.isLoadingReleases()()).toBe(false);
    });

    it('ignores the older request\'s failure', async () => {
      const { older, olderReq, deleted, reloads } = await deleteDuringLoad();
      reloads.forEach(r => r.flush({}));
      olderReq.flush('boom', { status: 500, statusText: 'Server Error' });
      await Promise.all([older, deleted]);

      expect(svc.releaseErrors()()).toEqual([]);
    });
  });

  it('records an error if loadReleases fails', async () => {
    const promise = svc.loadReleases();
    httpMock.expectOne(RELEASES_URL).flush(
      { error: { message: 'boom' } },
      { status: 500, statusText: 'Server Error' },
    );
    await promise;
    expect(svc.errors()().length).toBeGreaterThan(0);
    expect(svc.errors()()[0].title).toBe('helm-releases');
  });

  it('synchronise posts to chartrepos, snackbars success, resolves true', async () => {
    const promise = svc.synchronise({ guid: 'kube-1', name: 'My Repo' } as any);
    const req = httpMock.expectOne('/pp/v1/chartrepos/kube-1');
    expect(req.request.method).toBe('POST');
    req.flush(null);
    const ok = await promise;
    expect(ok).toBe(true);
    expect(snackbarCalls).toEqual([{ kind: 'open', message: 'Helm Repository synchronization started' }]);
  });

  it('synchronise snackbars error and resolves false on failure', async () => {
    const promise = svc.synchronise({ guid: 'kube-1', name: 'My Repo' } as any);
    httpMock.expectOne('/pp/v1/chartrepos/kube-1').flush(
      { error: { message: 'nope' } },
      { status: 500, statusText: 'Server Error' },
    );
    const ok = await promise;
    expect(ok).toBe(false);
    expect(snackbarCalls).toEqual([{ kind: 'error', message: `Failed to Synchronize Helm Repository 'My Repo'` }]);
  });

  it('refresh re-runs both legs', async () => {
    const promise = svc.refresh();
    httpMock.expectOne(RELEASES_URL).flush({});
    httpMock.expectOne(CHARTS_URL).flush({ data: [] });
    await promise;
    expect(svc.releasesLastFetched()()).not.toBeNull();
    expect(svc.chartsLastFetched()()).not.toBeNull();
  });

  // The releases request spans every endpoint, so an eviction while it is
  // on the wire must still drop the departed endpoint's share of it.
  it('drops a departed endpoint\'s releases from a late response', async () => {
    const promise = svc.loadReleases();
    const req = httpMock.expectOne(RELEASES_URL);

    TestBed.inject(KubeEndpointEviction).evict('kube-1');
    req.flush({
      'kube-1': [{ name: 'rel-a', namespace: 'ns1', info: { status: 'deployed' }, chart: { metadata: {} } }],
      'kube-2': [{ name: 'rel-b', namespace: 'ns2', info: { status: 'deployed' }, chart: { metadata: {} } }],
    });
    await promise;

    expect(svc.allReleases()().map(r => r.guid)).toEqual(['kube-2:ns2:rel-b']);
  });

  // Jetstream answers per endpoint; a cluster it could not list is that
  // endpoint's error entry, not "no releases".
  it('loadReleases records an endpoint\'s error entry with its reason and keeps the others', async () => {
    const promise = svc.loadReleases();
    httpMock.expectOne(RELEASES_URL).flush({
      'kube-1': [{ name: 'rel-a', namespace: 'ns1', info: { status: 'deployed' }, chart: { metadata: { version: '1.0.0' } } }],
      'kube-2': {
        error: { statusCode: 500, status: 'Could not list the Helm releases' },
        errorResponse: 'Kubernetes cluster unreachable',
      },
    });
    await promise;

    expect(svc.allReleases()().map(r => r.endpointId)).toEqual(['kube-1']);
    expect(svc.releaseErrors()()).toEqual([expect.objectContaining({
      title: 'helm-releases',
      detail: 'Could not list the Helm releases: Kubernetes cluster unreachable',
      affected: ['kube-2'],
    })]);
  });
});
