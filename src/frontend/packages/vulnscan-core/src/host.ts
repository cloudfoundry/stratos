// The agreement between this package and the console that hosts it. The
// host knows the signed-in user's foundations and forwards scanner calls
// for them; this package never talks to the network itself.
import type { QueryBody } from './api';

/** The console's id for a CF foundation (its endpoint GUID). */
export type FoundationId = string;

/** Whether the scanner serving a foundation answered the host's probe. */
export type ScannerState = 'served' | 'refused' | 'unreachable';

/** Why a foundation's answer is missing from a result. */
export type Coverage = 'refused' | 'unreachable' | 'not_served' | 'not_connected';

export interface Foundation {
  id: FoundationId;
  name: string;
  /** The CF API URL the scanner knows the foundation by; sent as `cf`. */
  apiUrl: string;
  scanner: ScannerState;
}

export interface Foundations {
  served: Foundation[];
  /** Connected foundations that no registered scanner serves. */
  unserved: number;
}

/**
 * One foundation per CF API URL, in the order the CFs first come. Stratos
 * lets one CF be registered as several endpoints, and asking each would
 * count the CF more than once. The first endpoint whose scanner is served
 * is kept, else the first.
 */
export function uniqueFoundations(fs: Foundation[]): Foundation[] {
  const kept = new Map<string, Foundation>();
  for (const f of fs) {
    const seen = kept.get(f.apiUrl);
    if (!seen || (seen.scanner !== 'served' && f.scanner === 'served')) {
      kept.set(f.apiUrl, f);
    }
  }
  return [...kept.values()];
}

/** A failed host call: the HTTP status and, when the host gave one, why. */
export class HostError extends Error {
  constructor(
    readonly status: number,
    readonly coverage: Coverage | null,
    message: string,
    /** False for a message the host made up, as the answer had none of its own. */
    readonly own = true,
  ) {
    super(message);
    this.name = 'HostError';
  }
}

export type ScannerPath = `/v1/${string}`;

export interface VulnscanHost {
  foundations(signal: AbortSignal): Promise<Foundations>;
  call<T>(id: FoundationId, method: 'GET' | 'POST', path: ScannerPath, body: unknown, signal: AbortSignal): Promise<T>;
  download(id: FoundationId, body: QueryBody, accept: 'text/csv' | 'application/x-ndjson', signal: AbortSignal): Promise<Blob>;
  links: {
    app(id: FoundationId, appGuid: string): string;
    /** The space route sits under its org, so the org GUID comes too. */
    space(id: FoundationId, orgGuid: string, spaceGuid: string): string;
    org(id: FoundationId, orgGuid: string): string;
  };
}
