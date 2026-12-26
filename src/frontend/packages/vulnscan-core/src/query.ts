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

/** The groups of droplets; each droplet is in one. */
export const DROPLET_GROUPS = ['running', 'deployable', 'failed'] as const;
export type DropletGroup = (typeof DROPLET_GROUPS)[number];

/** Chosen values: only those named, or all but those. */
export interface Choice<T> {
  but: boolean;
  values: T[];
}

export const EVERY: Choice<never> = { but: true, values: [] };
export const NONE: Choice<never> = { but: false, values: [] };

export interface Filters {
  foundations: Choice<FoundationId>;
  /** Places are chosen among those of the field before: orgs of the foundations, spaces of the orgs, apps of the spaces. */
  orgs: Choice<Tagged<string>>;
  spaces: Choice<Tagged<string>>;
  apps: Choice<Tagged<string>>;
  /** The severities to show: all six for no filter, none to ask nothing. */
  severities: Severity[];
  /** The groups of droplets to show; none to ask nothing. */
  droplets: DropletGroup[];
  vulnIds: string[];
}

export function allSeverities(f: Filters): boolean {
  return f.severities.length === SEVERITIES.length;
}

/**
 * The query body for one foundation, or null when the filters choose
 * nothing of it, no severity or no droplets (the scanner reads a query
 * without severities as all of them, and one without droplets as the
 * running ones). A row matches when it matches any selector, so only the
 * deepest places chosen are named.
 */
export function buildQuery(f: Filters, foundation: Foundation): QueryBody | null {
  if (f.foundations.values.includes(foundation.id) === f.foundations.but || f.severities.length === 0 || f.droplets.length === 0) {
    return null;
  }
  const mine = ({ values }: Choice<Tagged<string>>) => values.filter(t => t.foundation === foundation.id).map(t => t.value);
  let selectors: QueryBody['selectors'] = [];
  const exclude: NonNullable<QueryBody['exclude']> = [];
  for (const { choice, places } of [
    { choice: f.orgs, places: mine(f.orgs).map(org => ({ org })) },
    { choice: f.spaces, places: mine(f.spaces).map(space => ({ space })) },
    { choice: f.apps, places: mine(f.apps).map(app => ({ app })) },
  ]) {
    if (choice.but) {
      exclude.push(...places);
    } else if (places.length === 0) {
      return null;
    } else {
      selectors = places;
    }
  }

  const body: QueryBody = { cf: foundation.apiUrl, scope: 'visible', droplets: f.droplets };
  if (selectors.length > 0) {
    body.selectors = selectors;
  }
  if (exclude.length > 0) {
    body.exclude = exclude;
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
 * endpoints first, so a CF filter naming either endpoint of a CF asks it,
 * or leaves it out; then each CF is asked once (uniqueFoundations).
 */
export function queriesFor(f: Filters, fs: Foundation[]): { foundation: Foundation; body: QueryBody }[] {
  const { but, values } = f.foundations;
  const out = fs.filter(foundation => but && values.includes(foundation.id)).map(foundation => foundation.apiUrl);
  return uniqueFoundations(fs.filter(foundation => !out.includes(foundation.apiUrl) && buildQuery(f, foundation) !== null)).flatMap(foundation => {
    const body = buildQuery(f, foundation);
    return body ? [{ foundation, body }] : [];
  });
}
