import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import {
  Coverage,
  Foundation,
  FoundationId,
  Foundations,
  HostError,
  QueryBody,
  ScannerPath,
  ScannerState,
  VulnscanHost,
} from '@stratosui/vulnscan-core';

const BASE = '/pp/v1/vulnscan';

const COVERAGES: readonly string[] = ['refused', 'unreachable', 'not_served', 'not_connected'];

interface FoundationsAnswer {
  foundations: { id: string; name: string; api_url: string; scanner: ScannerState }[];
  unserved: number;
}

/**
 * The vulnscan core's host in Stratos: scanner calls go through the
 * backend's vulnscan routes under the signed-in user's own session.
 */
@Injectable({ providedIn: 'root' })
export class StratosVulnscanHost implements VulnscanHost {
  private readonly http = inject(HttpClient);

  foundations(signal: AbortSignal): Promise<Foundations> {
    return run(this.http.get<FoundationsAnswer>(`${BASE}/foundations`), signal)
      .then(answer => ({
        served: answer.foundations.map((f): Foundation => ({
          id: f.id,
          name: f.name,
          apiUrl: f.api_url,
          scanner: f.scanner,
        })),
        unserved: answer.unserved,
      }));
  }

  call<T>(id: FoundationId, method: 'GET' | 'POST', path: ScannerPath, body: unknown, signal: AbortSignal): Promise<T> {
    const url = scannerUrl(id, path);
    return run(
      method === 'GET' ? this.http.get<T>(url) : this.http.post<T>(url, body),
      signal,
    );
  }

  download(id: FoundationId, body: QueryBody, accept: 'text/csv' | 'application/x-ndjson', signal: AbortSignal): Promise<Blob> {
    return run(
      this.http.post(scannerUrl(id, '/v1/exports'), body, {
        headers: new HttpHeaders({ Accept: accept }),
        responseType: 'blob',
      }),
      signal,
    );
  }

  readonly links = {
    app: (id: FoundationId, appGuid: string): string => `/applications/${id}/${appGuid}/summary`,
    space: (id: FoundationId, orgGuid: string, spaceGuid: string): string =>
      `/cloud-foundry/${id}/organizations/${orgGuid}/spaces/${spaceGuid}/summary`,
    org: (id: FoundationId, orgGuid: string): string => `/cloud-foundry/${id}/organizations/${orgGuid}/summary`,
  };
}

function scannerUrl(id: FoundationId, path: ScannerPath): string {
  return `${BASE}/${encodeURIComponent(id)}${path}`;
}

/**
 * Settles with the request's answer. Aborting the signal unsubscribes, which
 * cancels the request, and rejects with the signal's reason.
 */
function run<T>(request: Observable<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      subscription.unsubscribe();
      reject(signal.reason);
    };
    const subscription = request.subscribe({
      next: resolve,
      error: (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        void toHostError(error).then(reject);
      },
      complete: () => signal.removeEventListener('abort', onAbort),
    });
    // A request that ended at once has nothing to cancel, and the signal
    // may outlive many of them.
    if (!subscription.closed) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

// The backend answers {"error": text}, plus a "coverage" that says why a
// foundation has no answer. A download's error body arrives as a Blob.
async function toHostError(error: unknown): Promise<HostError> {
  if (!(error instanceof HttpErrorResponse)) {
    return new HostError(0, null, error instanceof Error ? error.message : String(error));
  }
  const body = await readBody(error.error);
  const text = typeof body?.error === 'string' && body.error ? body.error : '';
  const coverage = typeof body?.coverage === 'string' && COVERAGES.includes(body.coverage)
    ? body.coverage as Coverage
    : null;
  return new HostError(error.status, coverage, text || error.statusText || error.message, text !== '');
}

async function readBody(body: unknown): Promise<{ error?: unknown; coverage?: unknown } | null> {
  try {
    const parsed: unknown = body instanceof Blob ? JSON.parse(await body.text()) : body;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
