// The page's filters, and the scanner query body they give for one
// foundation.
import type { QueryBody, Severity } from './api';
import { uniqueFoundations, type Foundation, type FoundationId } from './host';

/** A value that belongs to one foundation, such as an org's GUID. */
export interface Tagged<T> {
  foundation: FoundationId;
  value: T;
}

/** Every severity, worst first, as the scanner ranks them. */
export const SEVERITIES: readonly Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'NEGLIGIBLE', 'UNKNOWN'];

export interface Filters {
  /** The foundations to ask; empty for all of them. */
  foundations: FoundationId[];
  orgs: Tagged<string>[];
  spaces: Tagged<string>[];
  apps: Tagged<string>[];
  /** The severities to show: all six for no filter, none to ask nothing. */
  severities: Severity[];
  /** Running droplets, those the apps have but do not run, or both kinds. */
  droplets: 'running' | 'deployable' | 'all';
  vulnIds: string[];
}

export function allSeverities(f: Filters): boolean {
  return f.severities.length === SEVERITIES.length;
}

/**
 * The query body for one foundation, or null when the filters leave it
 * out or choose no severity (the scanner reads a query without
 * severities as all of them). Each org, space or app tagged with the
 * foundation is a selector of its own, so a row matches when it matches
 * any of them.
 */
export function buildQuery(f: Filters, foundation: Foundation): QueryBody | null {
  if (f.foundations.length > 0 && !f.foundations.includes(foundation.id)) {
    return null;
  }
  if (f.severities.length === 0) {
    return null;
  }
  const mine = (tagged: Tagged<string>[]) => tagged.filter(t => t.foundation === foundation.id).map(t => t.value);
  const selectors = [
    ...mine(f.orgs).map(org => ({ org })),
    ...mine(f.spaces).map(space => ({ space })),
    ...mine(f.apps).map(app => ({ app })),
  ];

  const body: QueryBody = { cf: foundation.apiUrl, scope: 'visible', droplets: f.droplets };
  if (selectors.length > 0) {
    body.selectors = selectors;
  }
  if (!allSeverities(f)) {
    body.severities = f.severities;
  }
  if (f.vulnIds.length > 0) {
    body.vuln_ids = f.vulnIds;
  }
  return body;
}

/**
 * The query for each CF the filters keep. The filters choose among the
 * endpoints first, so a CF filter naming either endpoint of a CF asks it;
 * then each CF is asked once (uniqueFoundations).
 */
export function queriesFor(f: Filters, fs: Foundation[]): { foundation: Foundation; body: QueryBody }[] {
  return uniqueFoundations(fs.filter(foundation => buildQuery(f, foundation) !== null)).flatMap(foundation => {
    const body = buildQuery(f, foundation);
    return body ? [{ foundation, body }] : [];
  });
}
