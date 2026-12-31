// The IDs a person looks up, and what the scanners could not check for them.
import type { CoverageReport } from './api';
import type { Foundation, VulnscanHost } from './host';
import type { Filters } from './query';
import { loadSummary, type SummaryView } from './summary';

const CVE = /^CVE-\d{4}-\d{4,}$/;
const GO = /^GO-\d{4}-\d{4,}$/;
const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;

/**
 * The CVE, GHSA or Go ID in a text, written as the scanner has it, or null.
 * The scanner compares IDs exactly: one in another case would be found
 * nowhere, which reads as an all-clear.
 */
export function readVulnId(text: string): string | null {
  const id = text.trim();
  const written = /^ghsa-/i.test(id) ? `GHSA-${id.slice(5).toLowerCase()}` : id.toUpperCase();
  return [CVE, GHSA, GO].some(form => form.test(written)) ? written : null;
}

/** The most IDs a scanner takes in one question. */
export const MAX_IDS = 100;

/** The parts of a text that can be IDs: what stands between spaces, line breaks, commas and semicolons. */
export function idParts(text: string): string[] {
  return text.split(/[\s,;]+/).filter(Boolean);
}

/** The IDs in a text, as readVulnId gives them, and the parts of it that are none, as typed: each once, in the order given. */
export function readVulnIds(text: string): { ids: string[]; wrong: string[] } {
  const ids = new Set<string>();
  const wrong = new Set<string>();
  for (const part of idParts(text)) {
    const id = readVulnId(part);
    if (id === null) {
      wrong.add(part);
    } else {
      ids.add(id);
    }
  }
  return { ids: [...ids], wrong: [...wrong] };
}

/** How many IDs are asked for at once. */
const AT_ONCE = 4;

/**
 * The summary for each ID alone, in the order given: a scanner counts the
 * droplets, apps and instances of one question together. Rejects when the
 * signal aborts, as loadSummary does.
 */
export async function loadSummaries(host: VulnscanHost, fs: Foundation[], f: Filters, ids: string[], signal: AbortSignal): Promise<SummaryView[]> {
  const summaries = new Array<SummaryView>(ids.length);
  // Each takes the next ID from the one iterator.
  const waiting = ids.entries();
  const ask = async () => {
    for (const [i, id] of waiting) {
      summaries[i] = await loadSummary(host, fs, { ...f, vulnIds: [id] }, signal);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, ask));
  return summaries;
}

/** The states of an app whose results can be used, and of one with nothing to scan. */
const CHECKED = ['scanned', 'stale', 'no_droplet'];

/** The apps with a running droplet that has no result. A state from a newer scanner counts as one: it is not known to be checked. */
export function uncheckedApps({ app_states }: Pick<CoverageReport, 'app_states'>): number {
  return Object.entries(app_states ?? {}).reduce((n, [state, apps]) => (CHECKED.includes(state) ? n : n + apps), 0);
}
