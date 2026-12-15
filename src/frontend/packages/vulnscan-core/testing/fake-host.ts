// A VulnscanHost for specs: it records every call and answers each with
// the function the spec gives it.
import type { FindingsPage, QueryBody, Row } from '../src/api';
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
    space: (id: FoundationId, org: string, space: string) => `/fake/${id}/orgs/${org}/spaces/${space}`,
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

/**
 * Answers /v1/findings from each foundation's list of pages: the first
 * page without a cursor, then page n for the cursor `p<n>`. A page given
 * as an Error is thrown instead. The total counts the rows of every page.
 */
export function pagedFindings(pages: Record<FoundationId, Array<Row[] | Error>>): (call: FakeCall) => FindingsPage {
  return call => {
    const { cursor } = call.body as QueryBody;
    const n = cursor ? Number(cursor.slice(1)) : 0;
    const page = pages[call.id][n];
    if (page instanceof Error) {
      throw page;
    }
    const total = pages[call.id].reduce((sum, p) => sum + (p instanceof Error ? 0 : p.length), 0);
    return { rows: page, next: n + 1 < pages[call.id].length ? `p${n + 1}` : '', scope: 'visible', total };
  };
}
