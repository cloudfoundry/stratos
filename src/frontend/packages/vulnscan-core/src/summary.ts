// The counts over every foundation, and the per-foundation outcome
// that says which foundations answered and why the others did not.
import type { Severity, Summary } from './api';
import { HostError, type Coverage, type Foundation, type VulnscanHost } from './host';
import { queriesFor, type DropletGroup, type Filters } from './query';

/** Why there is nothing to use of an answer that did come. */
const ANSWERED = [
  /** The scanner did not accept the request; its message says why. */
  'rejected',
  /** It is asked too often, and answers again after a while. */
  'rate_limited',
  /** It answered with another error. */
  'unusable',
  /** Its answer is not what was asked for, or not to the end. */
  'unread',
] as const;

/**
 * Why a foundation's answer is missing: the host's reason, or one of
 * those above. A foundation with one of those is not out of reach.
 */
export type Missing = Coverage | (typeof ANSWERED)[number];

/** Whether the scanner answered all the same. */
export function didAnswer(why: Missing): boolean {
  return (ANSWERED as readonly Missing[]).includes(why);
}

export type Outcome<T> =
  | { foundation: Foundation; ok: true; value: T }
  /** `partial`: a part of the answer came before it failed, and is used. */
  | { foundation: Foundation; ok: false; coverage: Missing; message: string; partial?: true };

export interface SummaryView {
  bySeverity: Record<Severity, number>;
  affectedApps: number;
  /** The groups of droplets asked for: the other counts are of these. */
  groups: DropletGroup[];
  /** The affected droplets of every group, whichever are asked for. */
  affectedDroplets: Record<DropletGroup, number>;
  /** How many of the findings in bySeverity only another engine than the scanner's primary reported. */
  alsoReported: number;
  /** What the affected ones are of; none while a scanner that answered does not say. */
  of?: { apps: number; instances: NonNullable<Summary['instances']> };
  outcomes: Outcome<Summary>[];
  /** The foundations whose counts are missing from the totals. */
  incomplete: Outcome<Summary>[];
}

/**
 * Asks every foundation at once and waits for all of them. A failure is
 * that foundation's outcome, with the reason whyMissing gives. Rejects
 * when the signal aborts, rather than reporting every foundation as
 * failed.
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
    const coverage = whyMissing(error);
    const message = error instanceof Error ? error.message : String(error);
    return { foundation, ok: false, coverage, message };
  });
}

/**
 * As settle, for a call that a scanner may be too old to know. The host
 * gives a reason with a 404 of its own; without one it is the scanner's.
 */
export async function settleNewer<T>(
  fs: Foundation[],
  ask: (foundation: Foundation) => Promise<T>,
  signal: AbortSignal,
): Promise<{ outcomes: Outcome<T>[]; tooOld: Foundation[] }> {
  const tooOld = new Set<Foundation>();
  const answers = await settle(
    fs,
    async foundation => {
      try {
        return await ask(foundation);
      } catch (error) {
        if (error instanceof HostError && error.status === 404 && !error.coverage) {
          tooOld.add(foundation);
        }
        throw error;
      }
    },
    signal,
  );
  return { outcomes: answers.filter(o => !tooOld.has(o.foundation)), tooOld: fs.filter(f => tooOld.has(f)) };
}

/**
 * Why a failed call gave no answer: the host's reason, when it has one,
 * else by the status. The host gives a reason for every failure to reach
 * the scanner, and for the scanner's refusal of the session. Any other
 * 400 to 499 is the scanner's answer or Stratos's own, as for a session
 * of Stratos that has ended.
 */
export function whyMissing(error: unknown): Missing {
  if (!(error instanceof HostError)) {
    return 'unreachable';
  }
  if (error.coverage) {
    return error.coverage;
  }
  switch (error.status) {
    case OK: return 'unread';
    case 400: return error.own ? 'rejected' : 'unusable';
    case 429: return 'rate_limited';
    default: return error.status > 400 && error.status < 500 ? 'unusable' : 'unreachable';
  }
}

/** The status of a call that was answered: an error with it is about the answer. */
const OK = 200;

/** The error for an answer that came but cannot be used. */
export function unusable(message: string): HostError {
  return new HostError(OK, null, message);
}

/**
 * A list of a scanner's answer. Throws when the answer has none, so that
 * inside `settle` it is that foundation's failure.
 */
export function listIn<T>(list: T[] | null | undefined, name: string): T[] {
  if (!Array.isArray(list)) {
    throw unusable(`The scanner's answer has no list of ${name}`);
  }
  return list;
}

/** The answer, when it has the counts the totals are made of. */
export function counted(answer: Summary | null): Summary {
  if (typeof answer?.affected_apps !== 'number' || !answer.by_severity || !answer.affected_droplets) {
    throw unusable("The scanner's answer has no counts");
  }
  return answer;
}

/** All the apps and instances of the CFs that answered, unless one of them does not say. */
function whole(outcomes: Outcome<Summary>[]): SummaryView['of'] {
  const of = { apps: 0, instances: { set: { total: 0, affected: 0 }, running: { total: 0, affected: 0 }, unknown_apps: 0 } };
  for (const { apps_total, instances } of outcomes.flatMap(o => (o.ok ? [o.value] : []))) {
    if (apps_total === undefined || !instances) {
      return undefined;
    }
    of.apps += apps_total;
    of.instances.unknown_apps += instances.unknown_apps;
    for (const which of ['set', 'running'] as const) {
      of.instances[which].total += instances[which].total;
      of.instances[which].affected += instances[which].affected;
    }
  }
  return of;
}

/** Summary counts for the filters, added up over the CFs that answer, each asked once. */
export async function loadSummary(host: VulnscanHost, fs: Foundation[], f: Filters, signal: AbortSignal): Promise<SummaryView> {
  const asked = queriesFor(f, fs);
  const outcomes = await settle(
    asked.map(a => a.foundation),
    async (foundation, i) => counted(await host.call<Summary>(foundation.id, 'POST', '/v1/summary', asked[i].body, signal)),
    signal,
  );

  const bySeverity: Record<Severity, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, NEGLIGIBLE: 0, UNKNOWN: 0 };
  const affectedDroplets: Record<DropletGroup, number> = { running: 0, deployable: 0, failed: 0 };
  let affectedApps = 0;
  let alsoReported = 0;
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      continue;
    }
    for (const severity of Object.keys(bySeverity) as Severity[]) {
      bySeverity[severity] += outcome.value.by_severity[severity] ?? 0;
    }
    for (const group of Object.keys(affectedDroplets) as DropletGroup[]) {
      affectedDroplets[group] += outcome.value.affected_droplets[group];
    }
    affectedApps += outcome.value.affected_apps;
    alsoReported += outcome.value.also_reported;
  }
  return { bySeverity, affectedApps, groups: f.droplets, affectedDroplets, alsoReported, of: whole(outcomes), outcomes, incomplete: outcomes.filter(o => !o.ok) };
}
