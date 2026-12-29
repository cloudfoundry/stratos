// What the cards of Statistics say of the orgs. Everything is counted from
// the summaries the page has already.
import { Foundation, OrgRow, OrgVuln, addCounts } from '@stratosui/vulnscan-core';

import { counted } from '../vulnerabilities/lists';
import { Card, CardGroup, Content, PARTIAL, byNumber, byWorst, none } from '../vulnerabilities/statistics';
import type { OrgViewKind } from './shown';
import { statesOf } from './wording';

export interface OrgFacts {
  /** The orgs the filters leave, and the vulnerabilities in them. */
  orgs: OrgRow[];
  vulns: OrgVuln[];
  foundations: Foundation[];
  /** The orgs of a CF are missing. */
  partial: boolean;
  /** Its own cards come first. */
  view: OrgViewKind;
}

const NOTHING_FOUND = 'No vulnerabilities found';

export function orgStatistics(f: OrgFacts): CardGroup[] {
  const unchecked = f.orgs.filter(o => !o.checked).length;
  const card = (id: string, title: string, { notes, ...content }: Content): Card => ({
    id, title, ...content,
    notes: [
      // Of orgs that were not checked, "none found" would pass for an all-clear.
      ...(content.lines.length === 0 && unchecked > 0 && unchecked === f.orgs.length ? ['Not checked yet'] : [...notes, ...(unchecked > 0 ? [`${counted(unchecked, 'org')} not checked yet`] : [])]),
      ...(f.partial ? [PARTIAL] : []),
    ],
  });
  const orgs = { title: 'Orgs', cards: [card('top-orgs', 'Orgs with the most critical', topOrgs(f)), card('apps-now', 'Apps now', appsNow(f))] };
  const vulns = {
    title: 'Vulnerabilities',
    cards: [card('top-vulns', 'Vulnerabilities in the most orgs', topVulns(f)), card('fix', 'Vulnerabilities with and without a fix', byFix(f))],
  };
  return f.view === 'org' ? [orgs, vulns] : [vulns, orgs];
}

function topOrgs(f: OrgFacts): Content {
  const having = f.orgs.filter(o => o.vulns.length > 0);
  const groups = having.map(o => ({ text: o.org_name, foundation: o.foundation.id, n: 0, by: o.bySeverity as Record<string, number> }));
  return having.length === 0 ? none(NOTHING_FOUND) : {
    notes: [`${counted(having.length, 'org')} with a vulnerability`, 'Each vulnerability counts once per org'],
    // No sum of the rest: several orgs can have the same one.
    ...byWorst(f, groups, () => ''),
  };
}

function topVulns(f: OrgFacts): Content {
  if (f.vulns.length === 0) {
    return none(NOTHING_FOUND);
  }
  const orgs = new Map<string, number>();
  for (const id of f.orgs.flatMap(o => o.vulns)) {
    orgs.set(id, (orgs.get(id) ?? 0) + 1);
  }
  // No sum of the rest: an org with several of them would count for each.
  return byNumber(f, f.vulns.map(v => ({ text: v.vuln_id, n: orgs.get(v.vuln_id) ?? 0, by: { [v.severity]: 1 } })), 'orgs', false, () => '');
}

function byFix({ vulns }: OrgFacts): Content {
  const fixable = vulns.filter(v => v.fix_available).length;
  return vulns.length === 0 ? none(NOTHING_FOUND) : {
    notes: [vulns.length === 1 ? '1 vulnerability' : `${vulns.length} vulnerabilities`],
    lines: [{ text: 'Fix available', value: String(fixable) }, { text: 'No fix known', value: String(vulns.length - fixable) }],
  };
}

function appsNow({ orgs }: OrgFacts): Content {
  const runStates: Record<string, number> = {};
  orgs.filter(o => o.checked).forEach(o => addCounts(runStates, o.runStates));
  const states = statesOf(runStates);
  const apps = states.reduce((n, s) => n + s.apps, 0);
  return {
    notes: [apps === 0 ? 'No apps' : `${counted(apps, 'app')}, as of the scanner's last check`],
    lines: states.map(({ words, apps: n }) => ({ text: words.charAt(0).toUpperCase() + words.slice(1), value: String(n) })),
  };
}
