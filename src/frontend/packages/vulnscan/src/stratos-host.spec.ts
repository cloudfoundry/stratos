import { HttpResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HostError } from '@stratosui/vulnscan-core';

import { StratosVulnscanHost } from './stratos-host';

describe('StratosVulnscanHost', () => {
  let host: StratosVulnscanHost;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    host = TestBed.inject(StratosVulnscanHost);
    http = TestBed.inject(HttpTestingController);
  });

  describe('foundations', () => {
    it('lists the foundations the backend answers, by their CF API URL', async () => {
      const asked = host.foundations(new AbortController().signal);
      const req = http.expectOne('/pp/v1/vulnscan/foundations');
      expect(req.request.method).toBe('GET');
      req.flush({
        foundations: [
          { id: 'cf-1', name: 'lab', api_url: 'https://api.lab.example.com', scanner: 'served' },
          { id: 'cf-2', name: 'old', api_url: 'https://api.old.example.com', scanner: 'unreachable' },
        ],
        unserved: 3,
      });

      expect(await asked).toEqual({
        served: [
          { id: 'cf-1', name: 'lab', apiUrl: 'https://api.lab.example.com', scanner: 'served' },
          { id: 'cf-2', name: 'old', apiUrl: 'https://api.old.example.com', scanner: 'unreachable' },
        ],
        unserved: 3,
      });
    });

    it('fails as a HostError', async () => {
      const asked = host.foundations(new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/foundations')
        .flush({ error: 'not signed in' }, { status: 401, statusText: 'Unauthorized' });

      const error: any = await asked.catch(e => e);
      expect(error).toBeInstanceOf(HostError);
      expect(error).toMatchObject({ status: 401, coverage: null, message: 'not signed in' });
    });
  });

  describe('call', () => {
    it('sends the path under the foundation and answers the body', async () => {
      const asked = host.call<{ ok: boolean }>('cf-1', 'POST', '/v1/summary', { cf: 'x' }, new AbortController().signal);
      const req = http.expectOne('/pp/v1/vulnscan/cf-1/v1/summary');
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ cf: 'x' });
      req.flush({ ok: true });

      expect(await asked).toEqual({ ok: true });
    });

    it('sends a GET without a body', async () => {
      const asked = host.call('cf-1', 'GET', '/v1/access?cf=x', null, new AbortController().signal);
      const req = http.expectOne('/pp/v1/vulnscan/cf-1/v1/access?cf=x');
      expect(req.request.method).toBe('GET');
      req.flush({});
      await asked;
    });

    it('maps a coverage body to HostError', async () => {
      const asked = host.call('cf-1', 'GET', '/v1/access', null, new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/cf-1/v1/access')
        .flush({ coverage: 'refused', error: 'scanner refused the token' }, { status: 403, statusText: 'Forbidden' });

      const error: any = await asked.catch(e => e);
      expect(error).toBeInstanceOf(HostError);
      expect(error).toMatchObject({ status: 403, coverage: 'refused', message: 'scanner refused the token' });
    });

    it('maps an error without coverage to HostError with no coverage', async () => {
      const asked = host.call('cf-1', 'GET', '/v1/access', null, new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/cf-1/v1/access')
        .flush({ error: 'path not allowed' }, { status: 400, statusText: 'Bad Request' });

      const error: any = await asked.catch(e => e);
      expect(error).toBeInstanceOf(HostError);
      expect(error).toMatchObject({ status: 400, coverage: null, message: 'path not allowed' });
    });

    it('ignores a coverage value it does not know', async () => {
      const asked = host.call('cf-1', 'GET', '/v1/access', null, new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/cf-1/v1/access')
        .flush({ coverage: 'gone', error: 'x' }, { status: 502, statusText: 'Bad Gateway' });

      expect(await asked.catch(e => e)).toMatchObject({ status: 502, coverage: null });
    });

    it('maps a body that is not JSON to HostError with the status text', async () => {
      const asked = host.call('cf-1', 'GET', '/v1/access', null, new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/cf-1/v1/access')
        .flush('<html></html>', { status: 502, statusText: 'Bad Gateway' });

      const error: any = await asked.catch(e => e);
      expect(error).toBeInstanceOf(HostError);
      expect(error).toMatchObject({ status: 502, coverage: null, own: false });
      expect(error.message).toContain('Bad Gateway');
    });

    it('keeps the status and the text of a refusal the scanner gives itself', async () => {
      const asked = host.call('cf-1', 'GET', '/v1/access', null, new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/cf-1/v1/access')
        .flush({ error: 'bad cursor' }, { status: 400, statusText: 'Bad Request' });

      expect(await asked.catch(e => e)).toMatchObject({ status: 400, coverage: null, message: 'bad cursor', own: true });
    });

    it('encodes the foundation id', async () => {
      const asked = host.call('a/b', 'GET', '/v1/access', null, new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/a%2Fb/v1/access').flush({});
      await asked;
    });

    it('aborting cancels the request', async () => {
      const abort = new AbortController();
      const asked = host.call('cf-1', 'GET', '/v1/access', null, abort.signal);
      const req = http.expectOne('/pp/v1/vulnscan/cf-1/v1/access');

      abort.abort(new DOMException('stop', 'AbortError'));

      expect(req.cancelled).toBe(true);
      expect(await asked.catch(e => e)).toMatchObject({ name: 'AbortError' });
    });

    it('sends nothing when the signal has already aborted', async () => {
      const abort = new AbortController();
      abort.abort();

      await expect(host.call('cf-1', 'GET', '/v1/access', null, abort.signal)).rejects.toBeDefined();
      http.expectNone('/pp/v1/vulnscan/cf-1/v1/access');
    });

    // One signal can go with many calls (the export menu's), so an answer
    // that comes at once, from a cache say, must not stay listening on it.
    it.each([
      ['an answer', () => of(new HttpResponse({ body: { ok: true } }))],
      ['a failure', () => throwError(() => new Error('no'))],
    ])('leaves no listener on the signal after %s that comes at once', async (_name, at) => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([at])), provideHttpClientTesting()] });
      const { signal } = new AbortController();
      const added = vi.spyOn(signal, 'addEventListener');
      const removed = vi.spyOn(signal, 'removeEventListener');

      await TestBed.inject(StratosVulnscanHost).call('cf-1', 'GET', '/v1/access', null, signal).catch(() => undefined);

      const left = added.mock.calls.map(([, listener]) => listener)
        .filter((listener, i) => !removed.mock.calls.some(([, gone], j) => gone === listener && removed.mock.invocationCallOrder[j] > added.mock.invocationCallOrder[i]));
      expect(left).toEqual([]);
    });
  });

  describe('download', () => {
    it('posts the query for the format asked and answers the blob', async () => {
      const asked = host.download('cf-1', { cf: 'x' } as never, 'text/csv', new AbortController().signal);
      const req = http.expectOne('/pp/v1/vulnscan/cf-1/v1/exports');
      expect(req.request.method).toBe('POST');
      expect(req.request.headers.get('Accept')).toBe('text/csv');
      expect(req.request.responseType).toBe('blob');
      expect(req.request.body).toEqual({ cf: 'x' });
      req.flush(new Blob(['a,b\n'], { type: 'text/csv' }));

      const blob = await asked;
      expect(blob).toBeInstanceOf(Blob);
      expect(await blob.text()).toBe('a,b\n');
    });

    it('reads a coverage answer out of an error blob', async () => {
      const asked = host.download('cf-1', { cf: 'x' } as never, 'application/x-ndjson', new AbortController().signal);
      http.expectOne('/pp/v1/vulnscan/cf-1/v1/exports').flush(
        new Blob([JSON.stringify({ coverage: 'unreachable', error: 'scanner down' })], { type: 'application/json' }),
        { status: 502, statusText: 'Bad Gateway' },
      );

      const error: any = await asked.catch(e => e);
      expect(error).toBeInstanceOf(HostError);
      expect(error).toMatchObject({ status: 502, coverage: 'unreachable', message: 'scanner down' });
    });

    it('aborting cancels the request', async () => {
      const abort = new AbortController();
      const asked = host.download('cf-1', { cf: 'x' } as never, 'text/csv', abort.signal);
      const req = http.expectOne('/pp/v1/vulnscan/cf-1/v1/exports');

      abort.abort();

      expect(req.cancelled).toBe(true);
      await expect(asked).rejects.toBeDefined();
    });
  });

  describe('links', () => {
    it('point at Stratos routes', () => {
      expect(host.links.app('cf-1', 'app-1')).toBe('/applications/cf-1/app-1/summary');
      expect(host.links.space('cf-1', 'org-1', 'space-1'))
        .toBe('/cloud-foundry/cf-1/organizations/org-1/spaces/space-1/summary');
      expect(host.links.org('cf-1', 'org-1')).toBe('/cloud-foundry/cf-1/organizations/org-1/summary');
    });
  });
});
