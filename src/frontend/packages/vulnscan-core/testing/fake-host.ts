// A VulnscanHost for specs: it records every call and answers each with
// the function the spec gives it.
import type { QueryBody } from '../src/api';
import type { Foundation, FoundationId, Foundations, ScannerPath, VulnscanHost } from '../src/host';

export interface FakeCall {
  id: FoundationId;
  method: 'GET' | 'POST';
  path: ScannerPath;
  body: unknown;
  signal: AbortSignal;
}

export class FakeHost implements VulnscanHost {
  readonly calls: FakeCall[] = [];

  constructor(
    private readonly answer: (call: FakeCall) => unknown,
    private readonly listed: Foundations = { served: [], unserved: 0 },
  ) {}

  async foundations(_signal: AbortSignal): Promise<Foundations> {
    return this.listed;
  }

  async call<T>(id: FoundationId, method: 'GET' | 'POST', path: ScannerPath, body: unknown, signal: AbortSignal): Promise<T> {
    const call = { id, method, path, body, signal };
    this.calls.push(call);
    return (await this.answer(call)) as T;
  }

  async download(_id: FoundationId, _body: QueryBody, _accept: string, _signal: AbortSignal): Promise<Blob> {
    throw new Error('FakeHost.download is not set up');
  }

  readonly links = {
    app: (id: FoundationId, guid: string) => `/fake/${id}/apps/${guid}`,
    space: (id: FoundationId, guid: string) => `/fake/${id}/spaces/${guid}`,
    org: (id: FoundationId, guid: string) => `/fake/${id}/orgs/${guid}`,
  };
}

/** A served foundation whose name and API URL derive from its id. */
export function foundation(id: FoundationId): Foundation {
  return { id, name: `CF ${id}`, apiUrl: `https://api.${id}.example.com`, scanner: 'served' };
}

/** Settles only by rejecting with the signal's reason once it aborts. */
export function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
}
