/**
 * App lifecycle (GH #5702) from one measurement of the foundation's apps and
 * their current droplets: buildpack vs docker vs cnb, which buildpacks apps
 * were actually staged with, and pinned vs detected. Pure — the measurement
 * service fetches, the export and the page project.
 *
 * The anonymous view never carries a buildpack name the foundation does not
 * define: a custom buildpack is named by its URL, so it folds into OTHER.
 */
import { StApp, StAppLifecycle } from '../../services/endpoint-data/stratos-types';
import { DeadRow } from './shape-dead-weight';
import { appLink, RankedRow, rank } from './shape-rank';

export const OTHER_BUILDPACKS = '(other)';

const LIFECYCLE_TYPES = ['buildpack', 'docker', 'cnb'];

export interface LifecycleComposition {
  /** All three kinds always present, so a missing kind reads as zero. */
  lifecycle_by_type: Record<string, number>;
  /** Over apps that stage from a buildpack; docker apps have neither. */
  buildpack_selection: { pinned: number; detected: number };
  /** Apps per buildpack (an app counts once per buildpack it was staged with). */
  buildpacks_used_by_apps: Record<string, number>;
}

/** The buildpacks one app's droplet reports, deduped, by the registered name. */
const usedBuildpacks = (app: StAppLifecycle): string[] => [
  ...new Set(app.buildpacks.map(b => b.name || b.buildpackName || b.detectOutput || '').filter(Boolean)),
];

/** Anonymous tallies; `defined` (the foundation's buildpack names) is what separates a custom buildpack from a system one. */
export const buildLifecycleComposition = (apps: StAppLifecycle[], defined?: string[]): LifecycleComposition => {
  const known = defined && new Set(defined);
  const isCustom = (name: string): boolean => (known ? !known.has(name) : /[:/]/.test(name));
  const byType: Record<string, number> = Object.fromEntries(LIFECYCLE_TYPES.map(type => [type, 0]));
  const selection = { pinned: 0, detected: 0 };
  const used: Record<string, number> = {};
  for (const app of apps) {
    byType[app.type] = (byType[app.type] ?? 0) + 1;
    if (app.type !== 'docker') {
      selection[app.pinned ? 'pinned' : 'detected']++;
    }
    for (const name of usedBuildpacks(app)) {
      const key = isCustom(name) ? OTHER_BUILDPACKS : name;
      used[key] = (used[key] ?? 0) + 1;
    }
  }
  return { lifecycle_by_type: byType, buildpack_selection: selection, buildpacks_used_by_apps: used };
};

/** Names of every buildpack some app was staged with, for the defined-minus-used comparison. */
export const usedBuildpackNames = (apps: StAppLifecycle[]): Set<string> =>
  new Set(apps.flatMap(usedBuildpacks));

/** Named: buildpacks by apps, custom ones included. The buildpacks tab is the nearest page. */
export const buildpackBoard = (cfGuid: string, apps: StAppLifecycle[]): RankedRow[] => {
  const counts = new Map<string, number>();
  for (const app of apps) {
    for (const name of usedBuildpacks(app)) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const link = ['/cloud-foundry', cfGuid, 'buildpacks'];
  return rank([...counts].map(([name, value]) => ({ guid: name, name, value, link })));
};

/**
 * Apps on a stack other than the foundation's default: the migration
 * stragglers. Apps that report no stack (docker) are not stragglers.
 */
export const stackStragglers = (cfGuid: string, apps: StApp[], defaultStack: string): DeadRow[] =>
  apps
    .filter(a => !!a.stackName && a.stackName !== defaultStack)
    .map(a => ({ guid: a.guid, name: a.name, why: `on ${a.stackName}`, link: appLink(cfGuid, a.guid) }))
    .sort((a, b) => a.why.localeCompare(b.why) || a.name.localeCompare(b.name));
