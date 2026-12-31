// The scanner's aggregate lists (by vulnerability, package and
// buildpack), merged over the foundations that answered. A CF's
// droplets, apps and orgs are its own, so counts add up; a CF answered
// through two endpoints is counted once.
import type { Buildpack, CVE, Package, Severity } from './api';
import type { Outcome } from './summary';

const RANK: Partial<Record<Severity, number>> = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, NEGLIGIBLE: 1 };

/** The scanner's severity rank (findings.severityRank), worst highest; anything else, UNKNOWN included, ranks lowest. */
export function severityRank(s: Severity): number {
  return RANK[s] ?? 0;
}

/**
 * Merges vulnerabilities by vuln_id. The severity is the worst over the
 * entries whose primary engine reported it, or over all entries when
 * none did, as the scanner chooses it over rows. The title is the first
 * there is, as an older scanner gives none. Listed headline first, then
 * worst first, then by vuln_id, as the scanner lists them.
 */
export function mergeCVEs(o: Outcome<{ cves: CVE[] }>[]): CVE[] {
  const merged = mergeBy(
    answered(o, v => v.cves),
    c => c.vuln_id,
    c => ({ ...c, engines: union(c.engines) }),
    (m, c) => {
      if (c.headline && !m.headline) {
        m.severity = c.severity;
      } else if (c.headline === m.headline && severityRank(c.severity) > severityRank(m.severity)) {
        m.severity = c.severity;
      }
      m.headline ||= c.headline;
      m.title ||= c.title;
      m.fix_available ||= c.fix_available;
      m.droplets += c.droplets;
      m.apps += c.apps;
      m.orgs += c.orgs;
      m.engines = union(m.engines, c.engines);
    },
  );
  return merged.sort(
    (a, b) => Number(b.headline) - Number(a.headline) || severityRank(b.severity) - severityRank(a.severity) || byText(a.vuln_id, b.vuln_id),
  );
}

/**
 * Merges packages by name and installed version. vuln_ids is the largest
 * count rather than the sum: the same package version has mostly the same
 * vulnerabilities on every foundation. Listed by name, then version.
 */
export function mergePackages(o: Outcome<{ packages: Package[] }>[]): Package[] {
  const merged = mergeBy(
    answered(o, v => v.packages),
    p => JSON.stringify([p.name, p.installed]),
    p => ({ ...p, by_severity: { ...p.by_severity }, engines: union(p.engines) }),
    (m, p) => {
      m.droplets += p.droplets;
      m.apps += p.apps;
      m.also_reported += p.also_reported;
      m.vuln_ids = Math.max(m.vuln_ids, p.vuln_ids);
      addCounts(m.by_severity, p.by_severity);
      m.engines = union(m.engines, p.engines);
    },
  );
  return merged.sort((a, b) => byText(a.name, b.name) || byText(a.installed, b.installed));
}

/** Merges buildpacks by name, version and stack. Listed in that order. */
export function mergeBuildpacks(o: Outcome<{ buildpacks: Buildpack[] }>[]): Buildpack[] {
  const merged = mergeBy(
    answered(o, v => v.buildpacks),
    b => JSON.stringify([b.name, b.version, b.stack]),
    b => ({ ...b, by_severity: { ...b.by_severity }, engines: union(b.engines) }),
    (m, b) => {
      m.droplets += b.droplets;
      m.apps += b.apps;
      m.also_reported += b.also_reported;
      addCounts(m.by_severity, b.by_severity);
      m.engines = union(m.engines, b.engines);
    },
  );
  return merged.sort((a, b) => byText(a.name, b.name) || byText(a.version, b.version) || byText(a.stack, b.stack));
}

/** The sum over the rows of each count named. */
export function sumCounts<K extends string>(rows: Record<NoInfer<K>, number>[], keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map(k => [k, rows.reduce((sum, row) => sum + row[k], 0)])) as Record<K, number>;
}

/** The severity counts of the rows, added up. */
export function sumSeverities(rows: { by_severity: Record<string, number> }[]): Record<string, number> {
  const sum: Record<string, number> = {};
  for (const row of rows) {
    addCounts(sum, row.by_severity);
  }
  return sum;
}

/** The items of the first answer from each CF. */
function answered<V, T>(o: Outcome<V>[], items: (v: V) => T[]): T[] {
  const seen = new Set<string>();
  return o.flatMap(outcome => {
    if (!outcome.ok || seen.has(outcome.foundation.apiUrl)) {
      return [];
    }
    seen.add(outcome.foundation.apiUrl);
    return items(outcome.value);
  });
}

/** Groups items by key: the first of a key is copied, the rest folded into the copy. */
function mergeBy<T>(items: T[], key: (t: T) => string, copy: (t: T) => T, fold: (into: T, t: T) => void): T[] {
  const by = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    const into = by.get(k);
    if (into) {
      fold(into, item);
    } else {
      by.set(k, copy(item));
    }
  }
  return [...by.values()];
}

/** The names in any of the lists, each once, in order. A scanner can leave a list out. */
function union(...lists: (string[] | null | undefined)[]): string[] {
  return [...new Set(lists.flatMap(list => list ?? []))].sort();
}

export function addCounts(into: Record<string, number>, from: Record<string, number>): void {
  for (const [k, n] of Object.entries(from ?? {})) {
    into[k] = (into[k] ?? 0) + n;
  }
}

/** Code unit order, as the scanner sorts strings. */
export function byText(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}
