// The findings of each app and org over every foundation, most critical
// first.
import type { AppCounts } from './api';
import { HostError, type Foundation, type FoundationId, type VulnscanHost } from './host';
import { addCounts, byText } from './lists';
import { SEVERITIES, queriesFor, type Filters } from './query';
import { listIn, settle, type Outcome } from './summary';

export type AppOf = AppCounts & { foundation: FoundationId };

export interface OrgOf {
  foundation: FoundationId;
  org_guid: string;
  org_name: string;
  by_severity: Record<string, number>;
  /** Its apps with findings. */
  apps: number;
}

export interface AppsView {
  apps: AppOf[];
  /** The foundations whose scanner is from before it could count apps. */
  tooOld: Foundation[];
  /** The other foundations whose apps are missing. */
  incomplete: Outcome<never>[];
}

/** Orders counts by severity: the most critical first, then the most high, and so on to unknown. */
export function compareCounts(a: Record<string, number>, b: Record<string, number>): number {
  for (const s of SEVERITIES) {
    const d = (b[s] ?? 0) - (a[s] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  return 0;
}

/** The apps with findings for the filters, over the CFs that answer, each asked once. */
export async function loadApps(host: VulnscanHost, fs: Foundation[], f: Filters, signal: AbortSignal): Promise<AppsView> {
  const asked = queriesFor(f, fs);
  const outcomes = await settle(
    asked.map(a => a.foundation),
    async (foundation, i) => {
      try {
        const answer = await host.call<{ apps: AppCounts[] } | null>(foundation.id, 'POST', '/v1/apps', asked[i].body, signal);
        return listIn(answer?.apps, 'apps');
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
  const view: AppsView = { apps: [], tooOld: [], incomplete: [] };
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      view.incomplete.push(outcome);
    } else if (outcome.value === 'too old') {
      view.tooOld.push(outcome.foundation);
    } else {
      view.apps.push(...outcome.value.map(app => ({ ...app, foundation: outcome.foundation.id })));
    }
  }
  view.apps.sort((a, b) => compareCounts(a.by_severity, b.by_severity)
    || byText(a.app_name, b.app_name) || byText(a.foundation, b.foundation) || byText(a.app_guid, b.app_guid));
  return view;
}

/** The orgs of the apps, in the same order. An org is one of its CF: names and GUIDs say nothing across CFs. */
export function orgsOf(apps: AppOf[]): OrgOf[] {
  const orgs = new Map<string, OrgOf>();
  for (const { foundation, org_guid, org_name, by_severity } of apps) {
    const key = `${foundation}|${org_guid}`;
    const org = orgs.get(key) ?? { foundation, org_guid, org_name, by_severity: {}, apps: 0 };
    orgs.set(key, org);
    addCounts(org.by_severity, by_severity);
    org.apps++;
  }
  return [...orgs.values()].sort((a, b) => compareCounts(a.by_severity, b.by_severity)
    || byText(a.org_name, b.org_name) || byText(a.foundation, b.foundation) || byText(a.org_guid, b.org_guid));
}
