import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HelmReleaseGraph, HelmReleaseResources } from '../workload.types';
import { HelmReleaseDataService } from './helm-release-data.service';

const GUID = 'cnsi-1:ns-a:rel-x';
const DETAIL_URL = '/pp/v1/helm/releases/cnsi-1/ns-a/rel-x';
const HISTORY_URL = '/pp/v1/helm/releases/cnsi-1/ns-a/rel-x/history';

describe('HelmReleaseDataService', () => {
  let svc: HelmReleaseDataService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        HelmReleaseDataService,
      ],
    });
    svc = TestBed.inject(HelmReleaseDataService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('starts with undefined surfaces and not-fetching', () => {
    expect(svc.releaseDetail(GUID)()).toBeUndefined();
    expect(svc.history(GUID)()).toBeUndefined();
    expect(svc.graph(GUID)()).toBeUndefined();
    expect(svc.resources(GUID)()).toBeUndefined();
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
  });

  it('loadReleaseDetail GETs the release URL and populates the signal', async () => {
    const promise = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    const req = httpMock.expectOne(DETAIL_URL);
    expect(req.request.method).toBe('GET');
    req.flush({ name: 'rel-x', namespace: 'ns-a', chart: { metadata: { name: 'nginx', version: '1.0.0' } } });
    await promise;
    const detail = svc.releaseDetail(GUID)();
    expect(detail?.name).toBe('rel-x');
    expect(detail?.chart.metadata.version).toBe('1.0.0');
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
  });

  it('isFetchingDetail is true while the request is in flight', async () => {
    const promise = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    expect(svc.isFetchingDetail(GUID)()).toBe(true);
    httpMock.expectOne(DETAIL_URL).flush({ name: 'rel-x', namespace: 'ns-a', chart: { metadata: {} } });
    await promise;
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
  });

  it('loadHistory GETs the history URL and stores the revisions array', async () => {
    const promise = svc.loadHistory('cnsi-1', 'ns-a', 'rel-x');
    const req = httpMock.expectOne(HISTORY_URL);
    expect(req.request.method).toBe('GET');
    // The answer is Helm's own list of releases.
    req.flush([
      { name: 'rel-x', version: 1, info: { status: 'superseded' }, chart: { metadata: { name: 'nginx', version: '1.0.0' } } },
      { name: 'rel-x', version: 2, info: { status: 'deployed' }, chart: { metadata: { name: 'nginx', version: '1.1.0' } } },
    ]);
    await promise;
    expect(svc.history(GUID)()).toHaveLength(2);
    expect(svc.history(GUID)()?.[1]).toEqual({
      revision: 2, status: 'deployed', chart: { name: 'nginx', version: '1.1.0' },
    });
  });

  it('setGraph / setResources populate the socket-fed signals', () => {
    const graph = { endpointId: 'cnsi-1', releaseTitle: 'rel-x', nodes: {}, links: {} } as HelmReleaseGraph;
    const resources = { endpointId: 'cnsi-1', releaseTitle: 'rel-x', kind: 'Resources', data: [] } as HelmReleaseResources;
    svc.setGraph(GUID, graph);
    svc.setResources(GUID, resources);
    expect(svc.graph(GUID)()).toBe(graph);
    expect(svc.resources(GUID)()).toBe(resources);
  });

  it('detail signal stays undefined and not-fetching on error', async () => {
    const promise = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    httpMock.expectOne(DETAIL_URL).flush({ error: { message: 'boom' } }, { status: 500, statusText: 'Server Error' });
    await promise;
    expect(svc.releaseDetail(GUID)()).toBeUndefined();
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
  });

  it('a failed reload clears the detail loaded before it', async () => {
    const detail = svc.releaseDetail(GUID);
    const first = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    httpMock.expectOne(DETAIL_URL).flush({ name: 'rel-x', namespace: 'ns-a', chart: { metadata: {} } });
    await first;
    expect(detail()?.name).toBe('rel-x');

    const reload = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    httpMock.expectOne(DETAIL_URL).flush({ error: { message: 'forbidden' } }, { status: 403, statusText: 'Forbidden' });
    await reload;
    expect(detail()).toBeUndefined();
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
  });

  it('a failed reload clears the history loaded before it', async () => {
    const history = svc.history(GUID);
    const first = svc.loadHistory('cnsi-1', 'ns-a', 'rel-x');
    httpMock.expectOne(HISTORY_URL).flush([{ version: 1, info: { status: 'deployed' } }]);
    await first;
    expect(history()).toHaveLength(1);

    const reload = svc.loadHistory('cnsi-1', 'ns-a', 'rel-x');
    httpMock.expectOne(HISTORY_URL).flush({ error: { message: 'forbidden' } }, { status: 403, statusText: 'Forbidden' });
    await reload;
    expect(history()).toBeUndefined();
  });

  it('returns stable signal identity per guid', () => {
    expect(svc.releaseDetail(GUID)).toBe(svc.releaseDetail(GUID));
    expect(svc.graph(GUID)).toBe(svc.graph(GUID));
  });

  // A reload after an upgrade or rollback must not be replaced by an
  // older load that lands last.
  it('keeps the newest detail and history when an older response lands last', async () => {
    const olderDetail = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    const newerDetail = svc.loadReleaseDetail('cnsi-1', 'ns-a', 'rel-x');
    const olderHistory = svc.loadHistory('cnsi-1', 'ns-a', 'rel-x');
    const newerHistory = svc.loadHistory('cnsi-1', 'ns-a', 'rel-x');
    const [d1, d2] = httpMock.match(DETAIL_URL);
    const [h1, h2] = httpMock.match(HISTORY_URL);
    d2.flush({ name: 'rel-x', version: 2 });
    h2.flush([{ version: 2 }]);
    await Promise.all([newerDetail, newerHistory]);
    // The newest load is done, so the release is no longer loading.
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
    d1.flush({ name: 'rel-x', version: 1 });
    h1.flush([{ version: 1 }]);
    await Promise.all([olderDetail, olderHistory]);
    expect((svc.releaseDetail(GUID)() as any).version).toBe(2);
    expect(svc.history(GUID)()).toEqual([{ revision: 2 }]);
    expect(svc.isFetchingDetail(GUID)()).toBe(false);
  });
});
