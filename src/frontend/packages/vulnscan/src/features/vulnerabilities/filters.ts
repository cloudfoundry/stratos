// The page's filters as they live in the URL query, so a filtered view
// can be linked and Back undoes a change:
//
//   cf=<endpoint id>                       repeated: only these
//   without_cf=<endpoint id>               repeated: all but these
//   org=, space=, app=<endpoint id>:<guid> and without_org= and so on: the same for
//                                          places; the GUID belongs to that CF
//   severity=<SEVERITY>                    repeated; absent for all of them
//   droplets=running|deployable|failed     repeated; absent for the running ones
//   view=cve|package|buildpack             absent for the view by app
//   show=statistics                        absent for the rows
//
// "none" as the value of any of them but view and show is none at all.
import { Params } from '@angular/router';
import {
  Choice, DROPLET_GROUPS, DropletGroup, EVERY, Filters, Foundation, FoundationId, NONE, SEVERITIES, Tagged, allSeverities, uniqueFoundations,
} from '@stratosui/vulnscan-core';

export type ViewKind = 'app' | 'cve' | 'package' | 'buildpack';
export const VIEWS: readonly ViewKind[] = ['app', 'cve', 'package', 'buildpack'];

export type PlaceKind = 'orgs' | 'spaces' | 'apps';
export type PlaceRef = Tagged<string>;

export type Field = 'foundations' | PlaceKind;

/** The fields, each choosing among what the one before it leaves. `name` is their name in the page's controls. */
export const FIELDS: readonly { field: Field; name: string; label: string; many: string; one: string }[] = [
  { field: 'foundations', name: 'cf', label: 'Cloud Foundry', many: 'Cloud Foundries', one: 'a Cloud Foundry' },
  { field: 'orgs', name: 'org', label: 'Org', many: 'orgs', one: 'an org' },
  { field: 'spaces', name: 'space', label: 'Space', many: 'spaces', one: 'a space' },
  { field: 'apps', name: 'app', label: 'App', many: 'apps', one: 'an app' },
];

export function isEvery(choice: Choice<unknown>): boolean {
  return choice.but && choice.values.length === 0;
}

export function isNone(choice: Choice<unknown>): boolean {
  return !choice.but && choice.values.length === 0;
}

const NOTHING = 'none';

/** What a query without parameters shows: every severity, in running droplets. */
export const NO_FILTERS: Filters = {
  foundations: EVERY,
  orgs: EVERY,
  spaces: EVERY,
  apps: EVERY,
  severities: [...SEVERITIES],
  droplets: ['running'],
  vulnIds: [],
};

/** The filters in a URL query; `all` gives every value of a key. */
export function readFilters(all: (key: string) => string[]): Filters {
  const choice = <T>(key: string, read: (values: string[]) => T[]): Choice<T> => {
    const values = read(all(key).filter(v => v !== NOTHING));
    return values.length === 0 && !all(key).includes(NOTHING) ? { but: true, values: read(all(`without_${key}`)) } : { but: false, values };
  };
  // Values it does not know count for nothing: a list with no known value
  // is the default, not "none".
  const group = <T extends string>(key: string, known: readonly T[], absent: T[]): T[] => {
    const values = known.filter(v => all(key).includes(v));
    return values.length > 0 || all(key).includes(NOTHING) ? values : absent;
  };
  const places = (values: string[]) => distinct(values.flatMap(v => {
    const i = v.indexOf(':');
    return i > 0 && i < v.length - 1 ? [{ foundation: v.slice(0, i), value: v.slice(i + 1) }] : [];
  }));
  return {
    foundations: choice('cf', values => distinct(values.filter(Boolean))),
    orgs: choice('org', places),
    spaces: choice('space', places),
    apps: choice('app', places),
    severities: group('severity', SEVERITIES, NO_FILTERS.severities),
    droplets: group<DropletGroup>('droplets', DROPLET_GROUPS, NO_FILTERS.droplets),
    vulnIds: [],
  };
}

export function readView(all: (key: string) => string[]): ViewKind {
  const view = all('view')[0];
  return VIEWS.find(v => v === view) ?? 'app';
}

/** The query params for the filters; null removes a key. */
export function filterParams(f: Filters): Params {
  const list = (values: string[]) => (values.length > 0 ? values : null);
  const choice = <T>(key: string, { but, values }: Choice<T>, write: (value: T) => string): Params => ({
    [key]: but ? null : (list(values.map(write)) ?? NOTHING),
    [`without_${key}`]: but ? list(values.map(write)) : null,
  });
  const place = (p: PlaceRef) => `${p.foundation}:${p.value}`;
  return {
    ...choice('cf', f.foundations, id => id),
    ...choice('org', f.orgs, place),
    ...choice('space', f.spaces, place),
    ...choice('app', f.apps, place),
    severity: allSeverities(f) ? null : (list(f.severities) ?? NOTHING),
    droplets: isSame(f.droplets, NO_FILTERS.droplets) ? null : (list(f.droplets) ?? NOTHING),
  };
}

/** Which of `values` are chosen. */
export function chosen<T>({ but, values: named }: Choice<T>, values: T[]): T[] {
  const keys = new Set(named.map(keyOf));
  return values.filter(v => keys.has(keyOf(v)) !== but);
}

/**
 * Checks a box, or unchecks it. `listed` is every box of the field, or
 * nothing while they are not all known: with all of them checked the
 * choice is all, also of what comes later, and with none it is none.
 */
export function toggle<T>(choice: Choice<T>, value: T, listed: T[] | undefined): Choice<T> {
  const others = choice.values.filter(v => !isSame(v, value));
  const next = { but: choice.but, values: others.length < choice.values.length ? others : [...choice.values, value] };
  const on = listed && chosen(next, listed).length;
  return on === undefined ? next : on === 0 ? NONE : on === listed?.length ? EVERY : next;
}

/** The place a place is in: the space of an app, the org of a space; nothing while the lists do not say. */
export type Within = (kind: 'spaces' | 'apps', place: PlaceRef) => string | undefined;

/**
 * Drops the places that lie in one no longer chosen, as their boxes go. A
 * field left with none of the places it named shows all again.
 */
export function prune(f: Filters, within: Within): Filters {
  const holds = (choice: Choice<PlaceRef>, foundation: FoundationId, value: string | undefined) =>
    value === undefined || chosen(choice, [{ foundation, value }]).length > 0;
  const keep = (choice: Choice<PlaceRef>, isIn: (p: PlaceRef) => boolean): Choice<PlaceRef> => {
    const values = choice.values.filter(p => chosen(f.foundations, [p.foundation]).length > 0 && isIn(p));
    return values.length === choice.values.length ? choice : values.length === 0 ? EVERY : { but: choice.but, values };
  };
  const orgs = keep(f.orgs, () => true);
  const inOrg = (space: PlaceRef) => holds(orgs, space.foundation, within('spaces', space));
  const spaces = keep(f.spaces, inOrg);
  const apps = keep(f.apps, app => {
    const space = within('apps', app);
    return holds(spaces, app.foundation, space) && (space === undefined || inOrg({ foundation: app.foundation, value: space }));
  });
  return { ...f, orgs, spaces, apps };
}

/**
 * Names each CF by the endpoint the core keeps for it (uniqueFoundations),
 * so a link that names a second endpoint of a CF still means that CF. Ids
 * of no listed endpoint stay as they are. A place in a CF that the link
 * does not choose is dropped, as the page would have.
 */
export function canonical(f: Filters, fs: Foundation[]): Filters {
  const kept = new Map(uniqueFoundations(fs).map(u => [u.apiUrl, u.id]));
  const id = (x: string) => {
    const endpoint = fs.find(e => e.id === x);
    return (endpoint && kept.get(endpoint.apiUrl)) ?? x;
  };
  const retag = ({ but, values }: Choice<PlaceRef>) => ({ but, values: distinct(values.map(x => ({ foundation: id(x.foundation), value: x.value }))) });
  return prune({
    ...f,
    foundations: { but: f.foundations.but, values: distinct(f.foundations.values.map(id)) },
    orgs: retag(f.orgs),
    spaces: retag(f.spaces),
    apps: retag(f.apps),
  }, () => undefined);
}

/** The CFs the filters name, themselves or by a place in them, to be shown. */
export function namedFoundations(f: Filters): FoundationId[] {
  const places = [f.orgs, f.spaces, f.apps].flatMap(c => (c.but ? [] : c.values.map(p => p.foundation)));
  return distinct([...(f.foundations.but ? [] : f.foundations.values), ...places]);
}

export function sameFilters(a: Filters, b: Filters): boolean {
  return isSame(a, b);
}

function isSame<T>(a: T, b: T): boolean {
  return keyOf(a) === keyOf(b);
}

function keyOf(value: unknown): string {
  return JSON.stringify(value);
}

function distinct<T>(values: T[]): T[] {
  return [...new Map(values.map(v => [keyOf(v), v])).values()];
}
