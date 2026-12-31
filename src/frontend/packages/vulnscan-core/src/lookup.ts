// The ID a person looks up, and what the scanners could not check for it.
import type { CoverageReport } from './api';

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

/** The states of an app whose results can be used, and of one with nothing to scan. */
const CHECKED = ['scanned', 'stale', 'no_droplet'];

/** The apps with a running droplet that has no result. A state from a newer scanner counts as one: it is not known to be checked. */
export function uncheckedApps({ app_states }: Pick<CoverageReport, 'app_states'>): number {
  return Object.entries(app_states ?? {}).reduce((n, [state, apps]) => (CHECKED.includes(state) ? n : n + apps), 0);
}
