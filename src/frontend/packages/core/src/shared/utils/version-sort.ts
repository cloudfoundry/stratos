import { naturalCompare } from './natural-sort';

export interface Version {
  /** The epoch, then the numbers. */
  readonly numbers: readonly number[];
  /** What follows the numbers: a pre-release goes before no text, any other after it. */
  readonly rest: string;
  readonly pre: boolean;
}

const VERSION = /^[~^>=\sv]*(?:(\d+):)?(\d+(?:\.\d+)*)([^+]*)/i;
// "-rc.3", "rc1", ".M2", "b2"; not "k", ".Final" or "b.post2".
const PRE_RELEASE = /^(-|[._]?(alpha|beta|preview|pre|dev|snapshot|milestone|rc|cr|[abm](?=\d)))/i;

function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim());
  if (!match) return null;
  const rest = match[3].trim();
  return { numbers: [Number(match[1] ?? 0), ...match[2].split('.').map(Number)], rest, pre: PRE_RELEASE.test(rest) };
}

/** Number by number, any count of them; a pre-release goes before its release. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i++) {
    const d = (a.numbers[i] ?? 0) - (b.numbers[i] ?? 0);
    if (d !== 0) return d;
  }
  return rank(a) - rank(b) || naturalCompare(a.rest, b.rest);
}

function rank({ rest, pre }: Version): number {
  return pre ? -1 : rest ? 1 : 0;
}

/** The lowest version of a list with commas, upper limits ("< 2") left out; null when there is none. */
export function lowestVersion(list: string): Version | null {
  let lowest: Version | null = null;
  for (const item of list.split(',')) {
    const version = item.trim().startsWith('<') ? null : parseVersion(item);
    if (version && (!lowest || compareVersions(version, lowest) < 0)) lowest = version;
  }
  return lowest;
}

/** A list of plain versions with the lowest first; ranges and other texts as they are. */
export function lowestFirst(list: string): string {
  if (/[<>=~^]/.test(list)) return list;
  const items = list.split(',').map(text => ({ text: text.trim(), version: parseVersion(text) }));
  if (items.some(i => !i.version)) return list;
  return items.sort((a, b) => compareVersions(a.version!, b.version!)).map(i => i.text).join(', ');
}
