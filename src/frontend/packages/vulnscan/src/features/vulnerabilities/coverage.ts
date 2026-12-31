import { CoverageReport, Foundation, FoundationId, Missing, Outcome, didAnswer } from '@stratosui/vulnscan-core';

import type { VulnscanEndpoints } from './endpoints';

export type Failed = Extract<Outcome<unknown>, { ok: false }>;

/**
 * One line for a CF whose answer is missing, naming it, what there is not
 * (`lacking`) and why. A CF that gave nothing for a reason of its own (no
 * session, no connection, no scanner) has that reason alone. One that gave
 * a part has both, or the part would pass for the whole. A scanner that
 * gave no answer is out of reach, unless it is known to have `answered`
 * something else.
 */
export function coverageLine(o: Failed, lacking: string, answered = false): string {
  const name = o.foundation.name;
  const missing = `${name}: ${lacking}`;
  const why: Record<Missing, string> = {
    refused: o.partial
      ? `${missing}. The scanner did not accept your session for ${name}, try reconnecting it`
      : `refused: the scanner did not accept your session for ${name}, try reconnecting it`,
    not_connected: o.partial
      ? `${missing}. Not connected, connect it on the Endpoints page`
      : `${name}: not connected, connect it on the Endpoints page`,
    not_served: o.partial ? `${missing}. No scanner serves it` : `${name}: no scanner serves it`,
    rejected: `${missing}. Request not accepted: ${shortened(o.message)}`,
    rate_limited: `${missing}. The scanner is asked too often, try again shortly`,
    unusable: `${missing}. The answer could not be used`,
    unread: missing,
    unreachable: answered ? missing : `${name}: unreachable`,
  };
  return why[o.coverage];
}

/** The most of a scanner's message that a line takes. */
const MESSAGE = 120;

function shortened(message: string): string {
  const text = message.replace(/\s+/g, ' ').trim();
  return text.length > MESSAGE ? `${text.slice(0, MESSAGE).trimEnd()}…` : text;
}

/** What to say of a CF that failed for several reasons: first those the person can act on, last that it is out of reach. */
const REASONS: readonly Missing[] = ['refused', 'not_connected', 'not_served', 'rejected', 'rate_limited', 'unusable', 'unread', 'unreachable'];

/** The failures of several loads, one per CF: the one whose reason comes first. */
function failedByCf(...lists: Outcome<unknown>[][]): Map<string, Failed> {
  const failed = new Map<string, Failed>();
  for (const o of lists.flat()) {
    const before = failed.get(o.foundation.apiUrl);
    if (!o.ok && (!before || REASONS.indexOf(o.coverage) < REASONS.indexOf(before.coverage))) {
      failed.set(o.foundation.apiUrl, o);
    }
  }
  return failed;
}

/**
 * What there is to say when no CF gave its totals. The totals and the
 * list are asked for apart: no scanner answered only when the list was
 * not read either.
 */
export const NO_TOTALS = {
  unasked: 'No scanner was asked',
  unanswered: 'No scanner answered',
  unread: 'The totals could not be read',
} as const;

/** One of the texts above, to go on a sentence. */
export function inSentence(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * The CFs (by API URL) that failed for both the totals and the list, and
 * answered neither: not with a refusal or with what cannot be used
 * either, nor in part.
 */
export function silentCfs(totals: Outcome<unknown>[], list: Outcome<unknown>[]): Set<string> {
  const noList = failedByCf(list);
  return new Set([...failedByCf(totals)].flatMap(([cf, o]) => {
    const other = noList.get(cf);
    return other && !didAnswer(o.coverage) && !didAnswer(other.coverage) ? [cf] : [];
  }));
}

/**
 * One line per CF that failed for the totals or for the list, or for
 * access, or else for the counts per app. Only a CF that answered neither
 * (one of `silent`) is out of reach: the line of any other says what is
 * missing.
 */
export function coverageLines(
  totals: Outcome<unknown>[], list: Outcome<unknown>[], access: Outcome<unknown>[], apps: Outcome<unknown>[], silent: Set<string>,
): string[] {
  const [noTotals, noList] = [failedByCf(totals), failedByCf(list)];
  const failed = failedByCf(totals, list, access);
  const lines = [...failed].map(([cf, o]) => {
    if (noTotals.has(cf) && noList.has(cf)) {
      // The reason can be that of the totals: the list was read in part all the same.
      return coverageLine({ ...o, partial: noList.get(cf)?.partial }, 'its totals and its list could not be read in full', !silent.has(cf));
    }
    if (noTotals.has(cf)) {
      return coverageLine(o, 'its totals could not be read', true);
    }
    if (noList.has(cf)) {
      return coverageLine(o, 'its list could not be read in full', true);
    }
    return coverageLine(o, 'its access could not be read');
  });
  const noApps = [...failedByCf(apps)].filter(([cf]) => !failed.has(cf)).map(([, o]) => coverageLine(o, 'its apps could not be counted', true));
  return [...lines, ...noApps];
}

/**
 * What a CF's scanner could not check: `n` droplets of the kind `which`
 * have a program whose version it could not read.
 */
export function unreadLine(name: string, n: number, which: string): string {
  return n === 1
    ? `${name}: 1 ${which} has a program whose version could not be read. It was not checked, so its vulnerabilities are not counted`
    : `${name}: ${n} ${which}s have a program whose version could not be read. These programs were not checked, so their vulnerabilities are not counted`;
}

/**
 * One line per CF with running droplets with such a program, or whose count of them did not come. A CF among `named`
 * (by API URL) has a line that says enough of a count that did not come.
 */
export function runtimeLines(coverage: Outcome<CoverageReport>[], named: Set<string>): string[] {
  return coverage.flatMap(o => {
    const name = o.foundation.name;
    if (!o.ok) {
      return named.has(o.foundation.apiUrl) ? [] : [`${name}: its unreadable programs could not be counted`];
    }
    const n = o.value.unparsed_runtime_droplets;
    return n === 0 ? [] : [unreadLine(name, n, 'running droplet')];
  });
}

/**
 * A load given up because the filters changed. Its result is discarded:
 * it says nothing about the scanner.
 */
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** The connected CFs without a scanner; empty for none. */
export function unservedLine(n: number): string {
  if (n === 0) {
    return '';
  }
  return n === 1 ? '1 connected Cloud Foundry endpoint has no scanner' : `${n} connected Cloud Foundry endpoints have no scanner`;
}

export const UNKNOWN_CF = 'Unknown Cloud Foundry';

/** A CF the filters name that no scanner here answers for, so nothing is asked of it. */
export interface MissingCf {
  id: FoundationId;
  name: string;
  line: string;
}

/**
 * The CFs of the CF filter that are not among the endpoints with a
 * scanner: a link can name a CF this viewer has not connected. They stay
 * in the filter (dropping one would widen the link to every CF) and
 * read as missing, never as a CF with no findings.
 */
export function missingCfs(ids: FoundationId[], served: Foundation[], endpoints: VulnscanEndpoints): MissingCf[] {
  return ids.filter(id => !served.some(f => f.id === id)).map(id => {
    const known = endpoints.find(id);
    if (!known) {
      return { id, name: UNKNOWN_CF, line: `${UNKNOWN_CF}: no such endpoint` };
    }
    const line = known.connected
      ? `${known.name}: no scanner serves it`
      : `${known.name}: not connected, connect it on the Endpoints page`;
    return { id, name: known.name, line };
  });
}
