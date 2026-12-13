// Headline counts over every foundation, and the per-foundation outcome
// that says which foundations answered and why the others did not.
import type { Severity, Summary } from './api';
import { HostError, type Coverage, type Foundation, type VulnscanHost } from './host';
import { buildQuery, type Filters } from './query';

export type Outcome<T> =
  | { foundation: Foundation; ok: true; value: T }
  | { foundation: Foundation; ok: false; coverage: Coverage; message: string };

export interface SummaryView {
  bySeverity: Record<Severity, number>;
  affectedApps: number;
  alsoReported: number;
  outcomes: Outcome<Summary>[];
  /** The foundations whose counts are missing from the totals. */
  incomplete: Outcome<Summary>[];
}

/**
 * Asks every foundation at once and waits for all of them. A failure is
 * that foundation's outcome, with the host's coverage when it gave one
 * and `unreachable` otherwise. Rejects when the signal aborts, rather than
 * reporting every foundation as failed.
 */
export async function settle<T>(
  fs: Foundation[],
  ask: (foundation: Foundation, index: number) => Promise<T>,
  signal: AbortSignal,
): Promise<Outcome<T>[]> {
  const results = await Promise.allSettled(fs.map(async (foundation, i) => ask(foundation, i)));
  signal.throwIfAborted();
  return results.map((result, i): Outcome<T> => {
    const foundation = fs[i];
    if (result.status === 'fulfilled') {
      return { foundation, ok: true, value: result.value };
    }
    const error = result.reason;
    const coverage = (error instanceof HostError && error.coverage) || 'unreachable';
    const message = error instanceof Error ? error.message : String(error);
    return { foundation, ok: false, coverage, message };
  });
}

/** Summary counts for the filters, added up over the foundations that answer. */
export async function loadSummary(host: VulnscanHost, fs: Foundation[], f: Filters, signal: AbortSignal): Promise<SummaryView> {
  const asked = fs.flatMap(foundation => {
    const body = buildQuery(f, foundation);
    return body ? [{ foundation, body }] : [];
  });
  const outcomes = await settle(
    asked.map(a => a.foundation),
    (foundation, i) => host.call<Summary>(foundation.id, 'POST', '/v1/summary', asked[i].body, signal),
    signal,
  );

  const bySeverity: Record<Severity, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, NEGLIGIBLE: 0, UNKNOWN: 0 };
  let affectedApps = 0;
  let alsoReported = 0;
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      continue;
    }
    for (const severity of Object.keys(bySeverity) as Severity[]) {
      bySeverity[severity] += outcome.value.by_severity[severity] ?? 0;
    }
    affectedApps += outcome.value.affected_apps;
    alsoReported += outcome.value.also_reported;
  }
  return { bySeverity, affectedApps, alsoReported, outcomes, incomplete: outcomes.filter(o => !o.ok) };
}
