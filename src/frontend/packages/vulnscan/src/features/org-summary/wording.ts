// What the page says of an org's apps. They are as the scanner last found
// them, so no text claims more than was seen then.
import { Affected, OrgRow, OrgTotals, OrgVuln } from '@stratosui/vulnscan-core';

import { counted, instancesOf, severityCounts } from '../vulnerabilities/lists';

/** The scanner's states of an app, in the order they are told, and their words. */
const STATES: readonly [string, string][] = [
  ['running', 'running'],
  ['deploying', 'deploying'],
  ['starting', 'starting'],
  ['failed', 'failed to start'],
  ['no_instances', 'scaled to none'],
  ['no_droplet', 'without a droplet'],
  ['stopped', 'stopped'],
  ['unknown', 'unknown'],
];

/** With an app in one of these, "none runs" would be a guess: a deploying app mostly runs the version before. */
const MAY_RUN = ['running', 'deploying', 'unknown'];

const NONE = '–';

export function appsNow({ apps, runStates, checked }: Pick<OrgRow, 'apps' | 'runStates' | 'checked'>): string {
  if (!checked) {
    return 'Not checked yet';
  }
  if (apps.total === 0) {
    return 'No apps';
  }
  const states = statesOf(runStates);
  const parts = states.map(({ words, apps: n }) => `${n} ${words}`).join(', ');
  return states.some(({ state }) => MAY_RUN.includes(state)) ? parts : `No apps running: ${parts}`;
}

/** The states that apps are in, in the order they are told. One from a newer scanner cannot be named here, so it is unknown. */
export function statesOf(runStates: Record<string, number>): { state: string; words: string; apps: number }[] {
  const known = new Set(STATES.map(([state]) => state));
  const others = Object.entries(runStates).reduce((n, [state, count]) => (known.has(state) ? n : n + count), 0);
  return STATES
    .map(([state, words]) => ({ state, words, apps: (runStates[state] ?? 0) + (state === 'unknown' ? others : 0) }))
    .filter(({ apps }) => apps > 0);
}

/** The first `most` names, and how many more there are. */
export function shortened(names: string[], most: number): string {
  const more = names.length - most;
  return names.slice(0, most).join(', ') + (more > 0 ? ` +${more} more` : '');
}

/** An org's vulnerabilities by severity. Without any, "none" would be a guess while something in it was not checked. */
export function vulnsBySeverity({ bySeverity, vulns, unscanned, unread }: Pick<OrgRow, 'bySeverity' | 'vulns' | 'unscanned' | 'unread'>): string {
  const notScanned = vulns.length === 0 && unscanned > 0 ? [`${counted(unscanned, 'app')} not scanned`] : [];
  // Said beside vulnerabilities too: nothing else tells in which org it is.
  const notRead = unread > 0 ? [`${counted(unread, 'droplet')} partly checked`] : [];
  const unchecked = [...notScanned, ...notRead];
  return [vulns.length === 0 && unchecked.length > 0 ? 'none found' : severityCounts(bySeverity), ...unchecked].join(', ');
}

/** The apps with a vulnerability: by name when they are few and known, else how many. Those with the same name are told once, with their number. */
export function appsOf({ apps, appNames }: Pick<OrgVuln, 'apps' | 'appNames'>): string {
  if (!appNames) {
    return apps === undefined ? 'not known' : counted(apps, 'app');
  }
  return [...new Set(appNames)].map(name => {
    const same = appNames.filter(n => n === name).length;
    return same > 1 ? `${name} (${counted(same, 'app')})` : name;
  }).join(', ');
}

/** What is said of the orgs without a vulnerability, left out of the list or in it. */
export function withoutLine(orgs: number, shown: boolean): string {
  const have = orgs === 1 ? 'has' : 'have';
  return shown
    ? `All orgs, with the ${orgs} that ${have} no vulnerability of these severities`
    : `${counted(orgs, 'org')} ${have} no vulnerability of these severities`;
}

/** As "12 of 13"; a dash for none at all. */
export function affectedOf({ affected, total }: Affected): string {
  return total === 0 ? NONE : `${affected} of ${total}`;
}

export function orgsLine(t: OrgTotals): string {
  return `${t.orgs.affected} of ${counted(t.orgs.total, 'org')} affected: ${t.apps.affected} of ${counted(t.apps.total, 'app')}${instancesOf(t.instances)}`;
}

export function vulnsLine(t: OrgTotals): string {
  const many = t.vulns === 1 ? '1 vulnerability' : `${t.vulns} vulnerabilities`;
  return t.vulns === 0 ? 'No vulnerabilities found' : `${many}, ${t.fixable} with a fix: ${severityCounts(t.bySeverity)}`;
}
