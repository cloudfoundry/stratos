// The orgs the viewer may have a summary of, over every foundation, and
// the vulnerabilities in them. Which org has which comes in the one
// answer of a scanner, so either can be narrowed by the other here.
import type { OrgSummaries, OrgSummary, Severity } from './api';
import { HostError, type Foundation, type VulnscanHost } from './host';
import { byText, severityRank } from './lists';
import { EVERY, allSeverities, queriesFor, type Filters } from './query';
import { listIn, settle, unusable, type Outcome } from './summary';

export type Affected = OrgSummary['apps'];

export interface OrgRow {
  foundation: Foundation;
  org_guid: string;
  org_name: string;
  apps: Affected;
  instances: OrgSummary['instances'];
  /** How many of its apps did what at the scanner's last check. */
  runStates: Record<string, number>;
  /** Whether the scanner has checked the apps at all. */
  checked: boolean;
  /** How many of its apps have a running droplet without a scan result. */
  unscanned: number;
  /** The IDs of its vulnerabilities, and how many of them there are by severity and with a fix. */
  vulns: string[];
  bySeverity: Partial<Record<Severity, number>>;
  fixable: number;
}

/** A vulnerability over all the orgs: the worst severity, and whether any has a fix. */
export interface OrgVuln {
  vuln_id: string;
  severity: Severity;
  fix_available: boolean;
  /** Every org that has it, by name; with its CF when several answer. */
  orgNames: string[];
}

export interface OrgsView {
  orgs: OrgRow[];
  /** Worst first, then by ID. */
  vulns: OrgVuln[];
  /** Of the CFs asked, but for those in tooOld. */
  outcomes: Outcome<OrgSummaries>[];
  /** The foundations whose scanner is from before it had org summaries. */
  tooOld: Foundation[];
}

export interface OrgTotals {
  orgs: Affected;
  apps: Affected;
  instances: OrgSummary['instances'];
  vulns: number;
  fixable: number;
  bySeverity: Partial<Record<Severity, number>>;
}

/**
 * Every org's summary over the CFs that answer, each asked once. The
 * filter for orgs is not asked for: the answer has every org, and the
 * scanner takes 100 names at most.
 */
export async function loadOrgs(host: VulnscanHost, fs: Foundation[], f: Filters, signal: AbortSignal): Promise<OrgsView> {
  const asked = queriesFor({ ...f, orgs: EVERY, spaces: EVERY, apps: EVERY }, fs).map(q => q.foundation);
  const answers = await settle(
    asked,
    async foundation => {
      const body = { cf: foundation.apiUrl, droplets: f.droplets, ...(allSeverities(f) ? {} : { severities: f.severities }) };
      try {
        return whole(await host.call<OrgSummaries | null>(foundation.id, 'POST', '/v1/org-summaries', body, signal));
      } catch (error) {
        // The host gives a reason with a 404 of its own; without one the
        // scanner does not know the call.
        if (error instanceof HostError && error.status === 404 && !error.coverage) {
          return 'too old';
        }
        throw error;
      }
    },
    signal,
  );
  const outcomes = answers.filter((o): o is Outcome<OrgSummaries> => !o.ok || o.value !== 'too old');
  return { ...merged(outcomes), outcomes, tooOld: answers.filter(o => o.ok && o.value === 'too old').map(o => o.foundation) };
}

/** The answer, when it has all that the rows are made of. */
function whole(answer: OrgSummaries | null): OrgSummaries {
  const vulns = listIn(answer?.cves, 'vulnerabilities').length;
  for (const org of listIn(answer?.orgs, 'orgs')) {
    if (!org.apps || !org.instances?.set || !org.instances.running) {
      throw unusable("The scanner's answer has an org without counts");
    }
    if (listIn(org.cves, 'vulnerabilities of an org').some(i => !(i >= 0 && i < vulns))) {
      throw unusable("The scanner's answer has an org with an unknown vulnerability");
    }
  }
  return answer!;
}

function merged(outcomes: Outcome<OrgSummaries>[]): { orgs: OrgRow[]; vulns: OrgVuln[] } {
  const byId = new Map<string, OrgVuln>();
  const answers = outcomes.flatMap(o => (o.ok ? [{ foundation: o.foundation, value: o.value }] : []));
  for (const { value } of answers) {
    for (const { vuln_id, severity, fix_available } of value.cves) {
      const v = byId.get(vuln_id);
      if (!v) {
        byId.set(vuln_id, { vuln_id, severity, fix_available, orgNames: [] });
        continue;
      }
      v.severity = severityRank(severity) > severityRank(v.severity) ? severity : v.severity;
      v.fix_available ||= fix_available;
    }
  }
  const orgs = answers.flatMap(({ foundation, value }) => value.orgs.map((o): OrgRow => {
    const vulns = (o.cves ?? []).map(i => value.cves[i].vuln_id);
    return {
      foundation, org_guid: o.org_guid, org_name: o.org_name, apps: o.apps, instances: o.instances,
      runStates: o.app_run_states ?? {}, checked: !!value.as_of, unscanned: unscanned(o.app_states), vulns, ...counts(vulns.map(id => byId.get(id)!)),
    };
  }));
  const byName = new Intl.Collator('en', { numeric: true });
  for (const { foundation, org_name, vulns } of [...orgs].sort((x, y) => byName.compare(x.org_name, y.org_name))) {
    vulns.forEach(id => byId.get(id)!.orgNames.push(answers.length > 1 ? `${org_name} (${foundation.name})` : org_name));
  }
  return { orgs, vulns: [...byId.values()].sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || byText(a.vuln_id, b.vuln_id)) };
}

/** The states of an app whose running droplets all have a result, if it has any. One from a newer scanner is not known to be. */
const WITH_RESULT = ['scanned', 'stale', 'no_droplet'];

function unscanned(states: Record<string, number> | null | undefined): number {
  return Object.entries(states ?? {}).reduce((n, [state, apps]) => (WITH_RESULT.includes(state) ? n : n + apps), 0);
}

function counts(vulns: OrgVuln[]): Pick<OrgRow, 'bySeverity' | 'fixable'> {
  const bySeverity: OrgRow['bySeverity'] = {};
  for (const { severity } of vulns) {
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
  }
  return { bySeverity, fixable: vulns.filter(v => v.fix_available).length };
}

/** The vulnerabilities that any of the orgs has. */
export function vulnsOf(orgs: OrgRow[], vulns: OrgVuln[]): OrgVuln[] {
  const theirs = new Set(orgs.flatMap(o => o.vulns));
  return vulns.filter(v => theirs.has(v.vuln_id));
}

/** The sums over the orgs. A vulnerability that several have counts once. */
export function orgTotals(orgs: OrgRow[], vulns: OrgVuln[]): OrgTotals {
  const sum = (of: (o: OrgRow) => Affected): Affected => ({
    total: orgs.reduce((n, o) => n + of(o).total, 0),
    affected: orgs.reduce((n, o) => n + of(o).affected, 0),
  });
  const theirs = vulnsOf(orgs, vulns);
  return {
    orgs: { total: orgs.length, affected: orgs.filter(o => o.vulns.length > 0).length },
    apps: sum(o => o.apps),
    instances: { set: sum(o => o.instances.set), running: sum(o => o.instances.running), unknown_apps: orgs.reduce((n, o) => n + o.instances.unknown_apps, 0) },
    vulns: theirs.length,
    ...counts(theirs),
  };
}
