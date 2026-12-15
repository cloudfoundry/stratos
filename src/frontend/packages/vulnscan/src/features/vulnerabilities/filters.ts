// The page's filters as they live in the URL query, so a filtered view
// can be linked and Back undoes a change:
//
//   cf=<endpoint id>                      repeated
//   org=, space=, app=<endpoint id>:<guid> repeated; the GUID belongs to that CF,
//                                         which counts as named by cf= too
//   severity=<SEVERITY>                   repeated; absent for all of them, "none" for none
//   droplets=deployable|all               absent for running droplets
//   view=cve|package|buildpack            absent for the view by app
import { Params } from '@angular/router';
import { Filters, Foundation, FoundationId, SEVERITIES, Severity, Tagged, allSeverities, uniqueFoundations } from '@stratosui/vulnscan-core';

export type ViewKind = 'app' | 'cve' | 'package' | 'buildpack';
export const VIEWS: readonly ViewKind[] = ['app', 'cve', 'package', 'buildpack'];

export type PlaceKind = 'orgs' | 'spaces' | 'apps';

const NO_SEVERITY = 'none';

/** What a query without parameters shows: every severity, in running droplets. */
export const NO_FILTERS: Filters = {
  foundations: [],
  orgs: [],
  spaces: [],
  apps: [],
  severities: [...SEVERITIES],
  droplets: 'running',
  vulnIds: [],
};

/** The filters in a URL query; `all` gives every value of a key. */
export function readFilters(all: (key: string) => string[]): Filters {
  const tagged = (key: string): Tagged<string>[] => distinctTags(all(key).flatMap(v => {
    const i = v.indexOf(':');
    return i > 0 && i < v.length - 1 ? [{ foundation: v.slice(0, i), value: v.slice(i + 1) }] : [];
  }));
  return {
    foundations: [...new Set(all('cf').filter(Boolean))],
    orgs: tagged('org'),
    spaces: tagged('space'),
    apps: tagged('app'),
    severities: readSeverities(all('severity')),
    droplets: all('droplets').find(isDroplets) ?? NO_FILTERS.droplets,
    vulnIds: [],
  };
}

// Values it does not know count for nothing: a list with no known value
// is the default, not "none".
function readSeverities(values: string[]): Severity[] {
  const named = SEVERITIES.filter(s => values.includes(s));
  return named.length > 0 || values.includes(NO_SEVERITY) ? named : [...SEVERITIES];
}

function isDroplets(value: string): value is Filters['droplets'] {
  return value === 'running' || value === 'deployable' || value === 'all';
}

export function readView(all: (key: string) => string[]): ViewKind {
  const view = all('view')[0];
  return VIEWS.find(v => v === view) ?? 'app';
}

/** The query params for the filters; null removes a key. */
export function filterParams(f: Filters): Params {
  const list = (values: string[]) => (values.length > 0 ? values : null);
  const tags = (t: Tagged<string>[]) => list(t.map(x => `${x.foundation}:${x.value}`));
  return {
    cf: list(f.foundations),
    org: tags(f.orgs),
    space: tags(f.spaces),
    app: tags(f.apps),
    severity: allSeverities(f) ? null : (list(f.severities) ?? NO_SEVERITY),
    droplets: f.droplets === 'running' ? null : f.droplets,
  };
}

/**
 * Adds an org, space or app pick. Its CF joins the CF filter: a CF is
 * narrowed only by the picks tagged with it, so without this a pick on
 * one CF would leave every other CF shown whole. A pick inside a picked
 * org or space (`within`) takes that one's place: the core ORs the
 * selectors, so the wider pick would show all of it.
 */
export function pickPlace(f: Filters, kind: PlaceKind, place: Tagged<string>, within?: { kind: PlaceKind; value: string }): Filters {
  const next: Filters = {
    ...f,
    foundations: f.foundations.includes(place.foundation) ? f.foundations : [...f.foundations, place.foundation],
    [kind]: distinctTags([...f[kind], place]),
  };
  if (within) {
    next[within.kind] = next[within.kind].filter(t => t.foundation !== place.foundation || t.value !== within.value);
  }
  return next;
}

/** Takes a CF out of the CF filter, and the picks tagged with it: they would bring it back. */
export function dropFoundation(f: Filters, id: FoundationId): Filters {
  const others = (t: Tagged<string>[]) => t.filter(x => x.foundation !== id);
  return { ...f, foundations: f.foundations.filter(x => x !== id), orgs: others(f.orgs), spaces: others(f.spaces), apps: others(f.apps) };
}

/**
 * Names each CF by the endpoint the core keeps for it (uniqueFoundations),
 * so a link that names a second endpoint of a CF still narrows that CF.
 * Ids of no listed endpoint stay as they are. The CF of each org, space
 * and app joins the CF filter, as it does for a pick (pickPlace).
 */
export function canonical(f: Filters, fs: Foundation[]): Filters {
  const kept = new Map(uniqueFoundations(fs).map(u => [u.apiUrl, u.id]));
  const id = (x: string) => {
    const endpoint = fs.find(e => e.id === x);
    return (endpoint && kept.get(endpoint.apiUrl)) ?? x;
  };
  const retag = (t: Tagged<string>[]) => distinctTags(t.map(x => ({ foundation: id(x.foundation), value: x.value })));
  const places = { orgs: retag(f.orgs), spaces: retag(f.spaces), apps: retag(f.apps) };
  const tagged = [...places.orgs, ...places.spaces, ...places.apps].map(t => t.foundation);
  return { ...f, ...places, foundations: [...new Set([...f.foundations.map(id), ...tagged])] };
}

export function sameFilters(a: Filters, b: Filters): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function distinctTags(t: Tagged<string>[]): Tagged<string>[] {
  const seen = new Set<string>();
  return t.filter(x => {
    const key = `${x.foundation}:${x.value}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
