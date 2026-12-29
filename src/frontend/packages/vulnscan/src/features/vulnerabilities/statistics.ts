// What the cards of Statistics say: how many findings, apps and orgs there
// are, and the values of each column on show with a number for each.
import { SignalListShownColumn, lowestFirst, naturalCompare } from '@stratosui/core';
import {
  AppsView, Buildpack, CVE, Foundation, FoundationId, MergedRow, Package, SEVERITIES, SummaryView, compareCounts, orgsOf, sumSeverities,
} from '@stratosui/vulnscan-core';

import type { ViewKind } from './filters';

export interface Place {
  org: string;
  space: string;
}

export interface Line {
  text: string;
  value: string;
  /** Where the app is, or the org and space that the line is about. */
  place?: Place;
  /** The CF of it, when there are several. */
  cf?: string;
  link?: string;
}

export interface Card {
  id: string;
  title: string;
  /** The title for a screen reader, when it is not to be read as it is written. */
  spoken?: string;
  /** What the numbers count, what is left out of them, or why there are none. */
  notes: string[];
  lines: Line[];
  /** Every value, when `lines` does not have them all. */
  all?: Line[];
  /** The person chooses the order: the newest or the most first. */
  orders?: true;
}

export interface CardGroup {
  title: string;
  cards: Card[];
}

export type Order = 'newest' | 'most';

export interface Facts {
  kind: ViewKind;
  /** The columns on show, in their order. */
  columns: readonly SignalListShownColumn[];
  /** The rows of the list; by app the findings, and `part` says whether those are all of them. */
  rows: readonly unknown[];
  part: 'first' | 'maxed' | 'all';
  /** CFs of which only some rows came: the list has them, but a count of them would be wrong. */
  leftOut: ReadonlySet<FoundationId>;
  /** The rows of a CF are missing. */
  partial: boolean;
  /** Nothing while it is read or when no CF gave its totals. */
  summary: SummaryView | undefined;
  summaryReading: boolean;
  apps: AppsView | undefined;
  appsReading: boolean;
  /** By app above the limit: the packages, which count what the rows cannot. */
  packages: readonly Package[] | undefined;
  packagesReading: boolean;
  packagesPartial: boolean;
  foundations: Foundation[];
  /** The filters name a CF that was not asked. */
  missing: boolean;
  order: Order;
  appLink: (foundation: FoundationId, guid: string) => string;
}

type Counts = Record<string, number>;
export type Content = Omit<Card, 'id' | 'title'>;
/** What tells whether a line has to name its CF. */
type Where = Pick<Facts, 'foundations'>;

const SHOWN = 5;
const COUNTING = 'Counting…';
const COULD_BE_READ = 'of the Cloud Foundry endpoints that could be read';
export const PARTIAL = `Of${COULD_BE_READ.slice(2)}`;
const UNREAD_TOTALS = 'The totals could not be read';
const NOT_WHOLE = 'The findings could not be read in full';
const TOO_MANY = 'Too many findings to count here. Narrow the filters to see this.';

/** What a row is, by view: one, and several. */
const ROW: Record<ViewKind, [string, string]> = {
  app: ['finding', 'findings'], cve: ['vulnerability', 'vulnerabilities'], package: ['package', 'packages'], buildpack: ['buildpack', 'buildpacks'],
};

const total = (by: Counts) => Object.values(by).reduce((sum, n) => sum + n, 0);
export const none = (...notes: string[]): Content => ({ notes, lines: [] });
const different = (n: number, unit: string) => `${n} different; ${unit} for each`;
const partly = (partial: boolean) => (partial ? [PARTIAL] : []);

/** The number of critical ones, and of the worst there are when none is. */
function worst(by: Counts): string {
  const s = SEVERITIES.find(severity => by[severity] > 0);
  return !s || s === 'CRITICAL' ? `${by['CRITICAL'] ?? 0} critical` : `0 critical, ${by[s]} ${s.toLowerCase()}`;
}

/** A value of a column, with what the rows that have it come to. */
export interface Group {
  text: string;
  place?: Place;
  foundation?: FoundationId;
  link?: string;
  n: number;
  by: Counts;
}

function groupRows<T>(rows: readonly T[], of: (row: T) => Pick<Group, 'text' | 'place' | 'foundation' | 'n' | 'by'>): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const { text, place, foundation, n, by } = of(row);
    const key = JSON.stringify([foundation, text]);
    const group = groups.get(key);
    if (group) {
      group.n += n;
      group.by = sumSeverities([{ by_severity: group.by }, { by_severity: by }]);
    } else {
      groups.set(key, { text, place, foundation, n, by });
    }
  }
  return [...groups.values()];
}

const byName = (a: Group, b: Group) => naturalCompare(a.text, b.text);
const mostFirst = (a: Group, b: Group) => b.n - a.n || compareCounts(a.by, b.by) || byName(a, b);
const criticalFirst = (a: Group, b: Group) => compareCounts(a.by, b.by) || byName(a, b);

/** The year and number of an ID such as CVE-2026-1534; other IDs do not say how old they are. */
const AGE = /^[A-Z0-9]+-((?:19|20)\d\d)-(\d+)$/;

function newestFirst(a: Group, b: Group): number {
  const [x, y] = [AGE.exec(a.text), AGE.exec(b.text)];
  return x && y ? +y[1] - +x[1] || +y[2] - +x[2] || byName(a, b) : Number(!!y) - Number(!!x) || byName(a, b);
}

export function nothingFound({ summary, summaryReading, apps, appsReading, missing }: Facts): boolean {
  return !summaryReading && !appsReading && !missing && summary?.incomplete.length === 0 && total(summary.bySeverity) === 0 && !apps?.apps.length;
}

export function statistics(f: Facts): CardGroup[] {
  const cards = COLUMNS[f.kind];
  return [
    { title: 'All findings', cards: [
      { id: 'top-apps', title: 'Apps with the most critical', ...topApps(f) },
      { id: 'top-orgs', title: 'Orgs with the most critical', ...topOrgs(f) },
      { id: 'all', title: 'Totals', ...allFindings(f) },
    ] },
    // App has no card by app: the first one is it.
    { title: 'By column', cards: f.columns.flatMap(({ key, header }) => (cards[key] ? [{ id: key, title: header, ...cards[key](f) }] : [])) },
  ].filter(group => group.cards.length > 0);
}

// Cards ---------------------------------------------------------------

/** The first of the groups in order, how many more there are, and all of them on demand. */
function values(f: Where, groups: Group[], value: (g: Group) => string, rest: (more: Group[]) => string): Pick<Card, 'lines' | 'all'> {
  const all = groups.map((g): Line => ({ text: g.text, value: value(g), place: g.place, cf: g.foundation && cfOf(f, g.foundation), link: g.link }));
  const more = groups.slice(SHOWN);
  return more.length === 0 ? { lines: all } : { lines: [...all.slice(0, SHOWN), { text: `${more.length} more`, value: rest(more) }], all };
}

const sumOfWorst = (groups: Group[]) => worst(sumSeverities(groups.map(g => ({ by_severity: g.by }))));

export const byWorst = (f: Where, groups: Group[], rest = sumOfWorst) => values(f, groups.sort(criticalFirst), g => worst(g.by), rest);

const sumOf = (groups: Group[]) => String(groups.reduce((sum, g) => sum + g.n, 0));

export function byNumber(f: Where, groups: Group[], unit: string, partial: boolean, rest = sumOf): Content {
  return {
    notes: [different(groups.length, unit), ...partly(partial)],
    ...values(f, groups.sort(mostFirst), g => String(g.n), rest),
  };
}

/** The name of a CF, when it needs saying. */
function cfOf(f: Where, id: FoundationId): string | undefined {
  return new Set(f.foundations.map(x => x.apiUrl)).size > 1 ? f.foundations.find(x => x.id === id)?.name ?? id : undefined;
}

const tooOld = (f: Facts) => (f.apps?.tooOld ?? []).map(cf => `The scanner of ${cf.name} is too old to count apps. Update it to see them.`);

/** A card of what the scanners count per app. */
function fromApps(f: Facts, thing: string, groups: (apps: AppsView) => Group[]): Content {
  if (!f.apps) {
    return none(f.appsReading ? COUNTING : 'The apps could not be counted');
  }
  const found = groups(f.apps);
  const partial = f.apps.incomplete.length > 0 || f.missing;
  const counted = `${found.length} ${thing}${found.length === 1 ? '' : 's'}${partial ? ` ${COULD_BE_READ}` : ''}`;
  if (found.length === 0) {
    return none(...(f.apps.incomplete.length > 0 ? ['The apps could not be counted'] : f.apps.tooOld.length > 0 ? [] : [counted]), ...tooOld(f));
  }
  return { notes: [counted, ...tooOld(f)], ...byWorst(f, found) };
}

const placeOf = (r: { org_name: string; space_name: string }): Place => ({ org: r.org_name, space: r.space_name });
const placeGroup = (r: Parameters<typeof placeOf>[0]) => ({ text: `${r.org_name} / ${r.space_name}`, place: placeOf(r) });

const topApps = (f: Facts) => fromApps(f, 'app', ({ apps }) => apps.map(a => (
  { text: a.app_name, place: placeOf(a), foundation: a.foundation, link: f.appLink(a.foundation, a.app_guid), n: 0, by: a.by_severity })));

const topOrgs = (f: Facts) => fromApps(f, 'org', ({ apps }) => orgsOf(apps).map(o => (
  { text: o.org_name, foundation: o.foundation, n: 0, by: o.by_severity })));

function allFindings(f: Facts): Content {
  const s = f.summary;
  if (!s) {
    return none(f.summaryReading ? COUNTING : UNREAD_TOTALS);
  }
  const line = (text: string, n: number | undefined): Line => ({ text, value: n === undefined ? '—' : String(n) });
  const orgs = f.apps && (f.apps.apps.length > 0 || f.apps.tooOld.length + f.apps.incomplete.length === 0) ? orgsOf(f.apps.apps).length : undefined;
  const lines = [
    line('Findings', total(s.bySeverity)), line('Apps', s.affectedApps), line('Orgs', orgs),
    line('Droplets', s.groups.reduce((sum, group) => sum + s.affectedDroplets[group], 0)),
  ];
  // Not beside totals with the findings of a CF whose rows are not all here.
  const held = f.kind === 'app' && f.part === 'all' && !s.outcomes.some(o => o.ok && f.leftOut.has(o.foundation.id));
  if (held) {
    const rows = findings(f);
    const fixed = rows.filter(r => r.fixed).length;
    lines.push(
      line('Different vulnerabilities', new Set(rows.map(r => r.vuln_id)).size),
      line('Different packages', new Set(rows.map(packageOf)).size),
      line('Fix known', fixed), line('No fix known', rows.length - fixed),
    );
  }
  const partial = s.incomplete.length > 0 || f.missing || !!f.apps?.incomplete.length;
  return { notes: [...partly(partial), ...tooOld(f)], lines };
}

/** The totals by severity, as in the heading: the worst first, and all of them. */
function severities(f: Facts): Content {
  if (!f.summary) {
    return none(f.summaryReading ? COUNTING : UNREAD_TOTALS);
  }
  return ofSeverity(f.summary.bySeverity, 'findings', f.summary.incomplete.length > 0 || f.missing);
}

function ofSeverity(by: Counts, unit: string, partial: boolean): Content {
  const lines = SEVERITIES.filter(s => by[s] > 0).map((s): Line => ({ text: s, value: String(by[s]) }));
  return { notes: [different(lines.length, unit), ...partly(partial)], lines };
}

function foundations(f: Facts): Content {
  if (!f.summary) {
    return none(f.summaryReading ? COUNTING : UNREAD_TOTALS);
  }
  const groups = f.summary.outcomes.flatMap(o => (o.ok ? [{ text: o.foundation.name, n: total(o.value.by_severity), by: o.value.by_severity }] : []));
  const unread = f.summary.incomplete.map((o): Line => ({ text: o.foundation.name, value: '—' }));
  const { lines, all } = values(f, groups.sort(mostFirst), g => String(g.n), sumOf);
  return {
    notes: [different(groups.length, 'findings'), ...partly(unread.length > 0 || f.missing)],
    lines: [...lines, ...unread],
    all: all && [...all, ...unread],
  };
}

// By app --------------------------------------------------------------

const packageOf = (r: MergedRow) => `${r.package} ${r.installed}`;
const findings = (f: Facts) => (f.rows as MergedRow[]).filter(r => !f.leftOut.has(r.foundation));

/** There are rows, but of no CF all of them: a count would say 0. */
const noneWhole = (f: Facts) => f.part === 'all' && f.rows.length > 0 && findings(f).length === 0;

/** Findings by a value of theirs; only every row can tell. */
const ofFindings = (text: (r: MergedRow) => string, content: typeof ordered = byNumber) => (f: Facts): Content => {
  if (f.part !== 'all' || noneWhole(f)) {
    return none(f.part === 'all' ? NOT_WHOLE : f.part === 'first' ? COUNTING : TOO_MANY);
  }
  return content(f, groupRows(findings(f), r => ({ text: text(r), n: 1, by: { [r.severity]: 1 } })), 'findings', f.partial);
};

function spaces(f: Facts): Content {
  return { ...countSpaces(f), spoken: 'Org and space' };
}

function countSpaces(f: Facts): Content {
  if (noneWhole(f)) {
    return none(NOT_WHOLE);
  }
  const groups = f.part === 'all'
    ? groupRows(findings(f), r => ({ ...placeGroup(r), foundation: r.foundation, n: 0, by: { [r.severity]: 1 } }))
    : undefined;
  return groups
    ? { notes: [`${groups.length} different`, ...partly(f.partial)], ...byWorst(f, groups) }
    : fromApps(f, 'space', ({ apps }) => groupRows(apps, a => ({ ...placeGroup(a), foundation: a.foundation, n: 0, by: a.by_severity })));
}

function packages(f: Facts): Content {
  if (f.part === 'all') {
    return ofFindings(packageOf)(f);
  }
  if (!f.packages) {
    return none(f.packagesReading || f.part === 'first' ? COUNTING : 'The packages could not be counted');
  }
  return byNumber(f, groupRows(f.packages, p => ({ text: `${p.name} ${p.installed}`, n: total(p.by_severity ?? {}), by: p.by_severity ?? {} })), 'findings', f.packagesPartial);
}

/** As byNumber, in the order the person chose. */
const ordered = (f: Facts, groups: Group[], unit: string, partial: boolean, rest = sumOf): Content => ({
  notes: [different(groups.length, unit), ...partly(partial)],
  ...values(f, groups.sort(f.order === 'newest' ? newestFirst : mostFirst), g => String(g.n), rest),
  orders: true,
});

// The other lists -----------------------------------------------------

type Counted = Package | Buildpack;

/** Rows by a value of theirs: how many there are, or how many findings those have. */
const ofRows = <T>(text: (row: T) => string, by: (row: T) => Counts, count: 'rows' | 'findings') => (f: Facts): Content =>
  byNumber(
    f,
    groupRows(f.rows as T[], row => ({ text: text(row) || 'not given', n: count === 'rows' ? 1 : total(by(row)), by: by(row) })),
    count === 'rows' ? ROW[f.kind][1] : 'findings',
    f.partial,
  );

const found = (row: Counted): Counts => row.by_severity ?? {};
const itself = (row: CVE): Counts => ({ [row.severity]: 1 });
const engines = (row: { engines: string[] }) => row.engines.join(', ');

/** A column of numbers: the highest, the lowest, and that of every row. */
const numbers = <T>(name: (row: T) => string, of: (row: T) => number, least = '') => (f: Facts): Content => {
  const [one, several] = ROW[f.kind];
  const rows = (f.rows as T[]).map(row => ({ text: name(row), n: of(row), by: {} })).sort((a, b) => b.n - a.n || byName(a, b));
  const notes = [`For each ${one}`, ...partly(f.partial)];
  if (rows.length === 0) {
    return none(...notes);
  }
  const highest = rows.filter(r => r.n === rows[0].n);
  const value = (n: number) => `${least}${n}`;
  return {
    notes,
    lines: [
      { text: 'Highest', value: value(rows[0].n) },
      { text: 'Highest for', value: highest.length === 1 ? highest[0].text : `${highest.length} ${several}` },
      { text: 'Lowest', value: value(rows[rows.length - 1].n) },
    ],
    all: rows.length > 1 ? rows.map(r => ({ text: r.text, value: value(r.n) })) : undefined,
  };
};

const packageName = (p: Package) => `${p.name} ${p.installed}`;
const buildpackName = (b: Buildpack) => [b.name, b.version, b.stack].filter(Boolean).join(' ');

function vulnerabilities(f: Facts): Content {
  const groups = (f.rows as CVE[]).map((c): Group => ({ text: c.vuln_id, n: c.droplets, by: itself(c) }));
  // No sum of the rest: a droplet with several of them would count for each.
  return ordered(f, groups, 'droplets', f.partial, () => '');
}

/** What each column's card has, by view and the key of the column. */
const COLUMNS: Record<ViewKind, Record<string, (f: Facts) => Content>> = {
  app: {
    place: spaces,
    cf: foundations,
    vuln: ofFindings(r => r.vuln_id, ordered),
    severity: severities,
    package: packages,
    fixed: ofFindings(r => lowestFirst(r.fixed) || 'no fix known'),
    engines: ofFindings(r => [...(r.engines ?? [])].sort().join(', ')),
  },
  cve: {
    vuln: vulnerabilities,
    severity: f => ofSeverity(sumSeverities((f.rows as CVE[]).map(c => ({ by_severity: itself(c) }))), 'vulnerabilities', f.partial),
    fix: ofRows<CVE>(c => (c.fix_available ? 'available' : 'none known'), itself, 'rows'),
    apps: numbers<CVE>(c => c.vuln_id, c => c.apps),
    droplets: numbers<CVE>(c => c.vuln_id, c => c.droplets),
    orgs: numbers<CVE>(c => c.vuln_id, c => c.orgs),
    engines: ofRows<CVE>(engines, itself, 'rows'),
  },
  package: {
    name: ofRows<Package>(p => p.name, found, 'findings'),
    installed: ofRows<Package>(p => p.installed, found, 'findings'),
    vulns: numbers<Package>(packageName, p => p.vuln_ids, 'at least '),
    severity: severities,
    apps: numbers<Package>(packageName, p => p.apps),
    droplets: numbers<Package>(packageName, p => p.droplets),
    engines: ofRows<Package>(engines, found, 'rows'),
  },
  buildpack: {
    name: ofRows<Buildpack>(b => b.name, found, 'findings'),
    version: ofRows<Buildpack>(b => b.version, found, 'rows'),
    stack: ofRows<Buildpack>(b => b.stack, found, 'rows'),
    severity: severities,
    apps: numbers<Buildpack>(buildpackName, b => b.apps),
    droplets: numbers<Buildpack>(buildpackName, b => b.droplets),
    engines: ofRows<Buildpack>(engines, found, 'rows'),
  },
};
