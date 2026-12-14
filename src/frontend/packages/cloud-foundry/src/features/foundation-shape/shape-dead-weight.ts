/**
 * Dead-weight lists (GH #5702): what a foundation carries that nothing uses,
 * by name. A list is null when the drain it needs has not run — "we have not
 * looked" must never read as "none".
 *
 * Unused buildpacks need two measurements (the defined list and the app
 * lifecycle, which says what each current droplet was staged with), so that
 * list stays null until both ran. Left out on purpose: quota assigned but
 * untouched, which needs quota usage per org and space this page does not
 * collect yet.
 */
import { StApp, StAppLifecycle, StOrg, StServiceInstance, StSpace, StUser } from '../../services/endpoint-data/stratos-types';
import { appLink, orgLink, spaceLink } from './shape-rank';
import { usedBuildpackNames } from './shape-lifecycle';

export interface DeadRow {
  guid: string;
  name: string;
  why: string;
  link: string[];
}

export interface DeadWeight {
  orgsNoSpaces: DeadRow[] | null;
  orgsNoApps: DeadRow[] | null;
  orgsNoUsers: DeadRow[] | null;
  appsNoRoutes: DeadRow[] | null;
  spacesServicesNoApps: DeadRow[] | null;
  buildpacksUnused: DeadRow[] | null;
}

/** An undefined input means that drain has not run. */
export interface DeadWeightInput {
  cfGuid: string;
  orgs: StOrg[];
  spaces?: StSpace[];
  apps?: StApp[];
  users?: StUser[];
  serviceInstances?: StServiceInstance[];
  /** Buildpack names the foundation defines (the ecosystem measurement). */
  buildpacksDefined?: string[];
  /** The app lifecycle measurement's rows. */
  lifecycle?: StAppLifecycle[];
}

const byName = (a: DeadRow, b: DeadRow): number => a.name.localeCompare(b.name);

export const deadWeight = ({ cfGuid, orgs, spaces, apps, users, serviceInstances, buildpacksDefined, lifecycle }: DeadWeightInput): DeadWeight => {
  const orgRows = (keep: (o: StOrg) => boolean, why: string): DeadRow[] =>
    orgs.filter(keep).map(o => ({ guid: o.guid, name: o.name, why, link: orgLink(cfGuid, o.guid) })).sort(byName);

  const orgOfSpace = new Map((spaces ?? []).map(s => [s.guid, s.orgGuid]));
  const orgsWithApps = new Set((apps ?? []).map(a => a.orgGuid ?? orgOfSpace.get(a.spaceGuid)));
  const spacesWithApps = new Set((apps ?? []).map(a => a.spaceGuid));
  const orgsWithSpaces = new Set((spaces ?? []).map(s => s.orgGuid));
  const orgsWithUsers = new Set((users ?? []).flatMap(u => [
    ...u.orgRoles.map(r => r.orgGuid),
    ...u.spaceRoles.map(r => r.orgGuid),
  ]));

  const instancesPerSpace = new Map<string, number>();
  for (const si of serviceInstances ?? []) {
    instancesPerSpace.set(si.space.guid, (instancesPerSpace.get(si.space.guid) ?? 0) + 1);
  }

  return {
    orgsNoSpaces: spaces ? orgRows(o => !orgsWithSpaces.has(o.guid), 'no spaces') : null,
    orgsNoApps: apps ? orgRows(o => !orgsWithApps.has(o.guid), 'no apps') : null,
    orgsNoUsers: users ? orgRows(o => !orgsWithUsers.has(o.guid), 'no users with a role') : null,
    appsNoRoutes: apps
      ? apps
          .filter(a => a.routes.length === 0)
          .map(a => ({ guid: a.guid, name: a.name, why: 'no routes', link: appLink(cfGuid, a.guid) }))
          .sort(byName)
      : null,
    spacesServicesNoApps:
      spaces && apps && serviceInstances
        ? spaces
            .filter(s => !spacesWithApps.has(s.guid) && instancesPerSpace.has(s.guid))
            .map(s => {
              const n = instancesPerSpace.get(s.guid) ?? 0;
              return {
                guid: s.guid,
                name: s.name,
                why: `${n} service instance${n === 1 ? '' : 's'}, no apps`,
                link: spaceLink(cfGuid, s.orgGuid, s.guid),
              };
            })
            .sort(byName)
        : null,
    buildpacksUnused:
      buildpacksDefined && lifecycle
        ? unusedBuildpacks(cfGuid, buildpacksDefined, lifecycle)
        : null,
  };
};

/** Defined names (a buildpack built for several stacks repeats) that no current droplet was staged with. */
const unusedBuildpacks = (cfGuid: string, defined: string[], lifecycle: StAppLifecycle[]): DeadRow[] => {
  const used = usedBuildpackNames(lifecycle);
  return [...new Set(defined)]
    .filter(name => !used.has(name))
    .map(name => ({ guid: name, name, why: 'no app staged with it', link: ['/cloud-foundry', cfGuid, 'buildpacks'] }))
    .sort(byName);
};
