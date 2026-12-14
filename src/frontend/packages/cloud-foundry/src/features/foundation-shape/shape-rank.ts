/**
 * Ranked, named leaderboards (GH #5702) from the session's drains: who holds
 * the most apps, spaces and assigned memory. Pure — the page decides who may
 * see the names and how deep to show.
 */
import { StApp, StOrg, StSpace } from '../../services/endpoint-data/stratos-types';

/** Rows shown per list until the operator picks another depth. */
export const DEFAULT_SHOW_TOP = 10;

/** The depth control's choices; null is "All". */
export const SHOW_TOP_OPTIONS: readonly (number | null)[] = [10, 25, 50, null];

export interface RankedRow {
  guid: string;
  name: string;
  value: number;
  /** Share of the list's top value, 0-100, for the bar. */
  pct: number;
  /** Router commands for the console page of this org, space or app. */
  link: string[];
}

export interface Leaderboards {
  orgsByApps: RankedRow[];
  orgsBySpaces: RankedRow[];
  orgsByMemory: RankedRow[];
  spacesByApps: RankedRow[];
  appsByMemory: RankedRow[];
}

export const orgLink = (cfGuid: string, orgGuid: string): string[] =>
  ['/cloud-foundry', cfGuid, 'organizations', orgGuid];
export const spaceLink = (cfGuid: string, orgGuid: string, spaceGuid: string): string[] =>
  [...orgLink(cfGuid, orgGuid), 'spaces', spaceGuid, 'summary'];
export const appLink = (cfGuid: string, appGuid: string): string[] => ['/applications', cfGuid, appGuid];

const tally = <T>(items: T[], key: (item: T) => string | undefined, weight: (item: T) => number = () => 1) => {
  const totals = new Map<string, number>();
  for (const item of items) {
    const k = key(item);
    if (k) {
      totals.set(k, (totals.get(k) ?? 0) + weight(item));
    }
  }
  return totals;
};

/** Largest first, ties by name; zero rows are not a ranking and are left out. */
export const rank = (
  entries: { guid: string; name: string; value: number; link: string[] }[]
): RankedRow[] => {
  const rows = entries
    .filter(entry => entry.value > 0)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const top = rows[0]?.value ?? 0;
  return rows.map(row => ({ ...row, pct: (row.value / top) * 100 }));
};

const assignedMemory = (app: StApp): number => (app.memory ?? 0) * app.instances;

export const rankBoards = (cfGuid: string, orgs: StOrg[], spaces: StSpace[], apps: StApp[]): Leaderboards => {
  const appsByOrg = tally(apps, a => a.orgGuid);
  const spacesByOrg = tally(spaces, s => s.orgGuid);
  const memoryByOrg = tally(apps, a => a.orgGuid, assignedMemory);
  const appsBySpace = tally(apps, a => a.spaceGuid);
  const orgRows = (values: Map<string, number>) =>
    rank(orgs.map(o => ({ guid: o.guid, name: o.name, value: values.get(o.guid) ?? 0, link: orgLink(cfGuid, o.guid) })));
  return {
    orgsByApps: orgRows(appsByOrg),
    orgsBySpaces: orgRows(spacesByOrg),
    orgsByMemory: orgRows(memoryByOrg),
    spacesByApps: rank(
      spaces.map(s => ({
        guid: s.guid,
        name: s.name,
        value: appsBySpace.get(s.guid) ?? 0,
        link: spaceLink(cfGuid, s.orgGuid, s.guid),
      }))
    ),
    appsByMemory: rank(
      apps.map(a => ({ guid: a.guid, name: a.name, value: assignedMemory(a), link: appLink(cfGuid, a.guid) }))
    ),
  };
};

/** The first `depth` rows; null shows them all. */
export const takeTop = <T>(rows: T[], depth: number | null): T[] => (depth === null ? rows : rows.slice(0, depth));
