import { HttpClient } from '@angular/common/http';
import { computed, Injectable, Injector, inject } from '@angular/core';
import { combineLatest, defer, EMPTY, from, Observable, of as observableOf, of } from 'rxjs';
import { take,
  catchError,
  combineLatestWith,
  distinctUntilChanged,
  expand,
  filter,
  map,
  mergeMap,
  reduce,
  shareReplay,
  startWith,
  switchMap,
} from 'rxjs/operators';

import { naturalCompare } from '@stratosui/core';
import { combineLatestOrEmpty, observeSignal } from '@stratosui/store';

import { CurrentUserPermissionsService } from '../../../../../../core/src/core/permissions/current-user-permissions.service';
import { APIResource, EntityInfo } from '../../../../../../store/src/types/api.types';
import { IOrganization, ISpace } from '../../../../cf-api.types';
import { CfCurrentUserRolesDataService } from '../../../../services/cf-current-user-roles-data.service';
import { CfUsersRolesDataService } from '../../../../services/domain-data/cf-users-roles-data.service';
import { StOrg, StOrgDetail, StSpace, StUser } from '../../../../services/endpoint-data/stratos-types';
import { orgRolesFromStUser, spaceRolesFromStUser } from '../../../../shared/data-services/st-user-roles';
import { createDefaultOrgRoles, createDefaultSpaceRoles } from '../../../../services/domain-data/cf-users-roles-data.service';
import { IUserPermissionInOrg, OrgUserRoleNames, SpaceUserRoleNames, UserRoleInOrg, UserRoleInSpace } from '../../../../store/types/cf-user.types';
import { CfRoleChange, CfUserRolesSelected } from '../../../../store/types/users-roles.types';
import { CfUserPermissionsChecker } from '../../../../user-permissions/cf-user-permissions-checkers';
import { fetchCfUserRolesForEndpoint } from '../../../../user-permissions/cf-user-roles-fetch';
import { canUpdateOrgSpaceRoles } from '../../cf.helpers';

function adaptOrgToApiResource(org: StOrg | StOrgDetail): APIResource<IOrganization> {
  return {
    metadata: {
      guid: org.guid,
      url: '',
      created_at: org.createdAt ?? '',
      updated_at: org.updatedAt ?? '',
    },
    entity: {
      name: org.name,
      guid: org.guid,
      cfGuid: org.cnsiGuid,
    } as IOrganization,
  };
}

@Injectable({
  providedIn: 'root'
})
export class CfRolesService {
  private userPerms = inject(CurrentUserPermissionsService);
  private rolesData = inject(CfUsersRolesDataService);
  private currentUserRoles = inject(CfCurrentUserRolesDataService);
  private http = inject(HttpClient);
  private injector = inject(Injector);


  existingRoles$: Observable<CfUserRolesSelected>;
  newRoles$: Observable<IUserPermissionInOrg>;
  loading$: Observable<boolean>;
  cfOrgs: { [cfGuid: string]: Observable<APIResource<IOrganization>[]>, } = {};
  private cfOrgNames: { [cfGuid: string]: Observable<StOrg[]>, } = {};
  // Per-org space cache (keyed `${cfGuid}:${orgGuid}`). Survives re-subscription
  // (shareReplay, no refCount) so re-expanding a section reuses the result.
  private cfOrgSpaces: { [key: string]: Observable<{ guid: string; name: string }[]>, } = {};
  private users$: Observable<StUser[]>;

  /**
   * Given a list of orgs or spaces remove those that the connected user cannot edit roles in.
   */
  static filterEditableOrgOrSpace<T extends IOrganization | ISpace>(
    userPerms: CurrentUserPermissionsService,
    isOrg: boolean,
    orgOrSpaces$: Observable<APIResource<T>[]>,
    cfGuid: string,
  ): Observable<APIResource<T>[]> {
    return orgOrSpaces$.pipe(
      // Create an observable containing the original list of organisations and a corresponding list of whether an org can be edited.
      // An empty list must still emit, or the caller waits forever.
      switchMap(orgsOrSpaces => {
        return combineLatest([
          observableOf(orgsOrSpaces),
          combineLatestOrEmpty(orgsOrSpaces.map(orgOrSpace => CfRolesService.canEditOrgOrSpace(
            userPerms,
            orgOrSpace.metadata.guid,
            // entity.cfGuid is typed optional on IOrganization/ISpace; the cnsi
            // is always known by the caller, so fall back to it.
            orgOrSpace.entity.cfGuid ?? cfGuid,
            isOrg ? orgOrSpace.metadata.guid : ((orgOrSpace as APIResource<ISpace>).entity.organization_guid),
            isOrg ? CfUserPermissionsChecker.ALL_SPACES : orgOrSpace.metadata.guid,
          )))]);
      }),
      // Filter out orgs than the current user cannot edit
      map(([orgs, canEdit]) => orgs.filter(org => {
        const entry = canEdit.find(canEditOrgOrSpace => canEditOrgOrSpace.guid === org.metadata.guid);
        return !!entry && entry.canEdit;
      })),
    );
  }

  /**
   * Create an observable with an org/space guids and whether it can be edited by the connected user
   */
  static canEditOrgOrSpace(
    userPerms: CurrentUserPermissionsService,
    guid: string,
    cfGuid: string,
    orgGuid: string,
    spaceGuid: string): Observable<{ guid: string, canEdit: boolean, }> {
    // Read once, as the list is filtered when it arrives.
    return observableOf({ guid, canEdit: canUpdateOrgSpaceRoles(userPerms, cfGuid, orgGuid, spaceGuid)() });
  }

  constructor() {
    // This service is a root singleton shared by every dialog. observeSignal
    // reads the signal fresh on each subscribe, and shareReplay with refCount
    // drops the cached value once the last subscriber leaves, so a new dialog
    // never sees the previous dialog's users or roles. (toObservable() would
    // replay the last value it pushed, which can be the previous users.)
    this.users$ = observeSignal(this.rolesData.users, this.injector);
    this.existingRoles$ = this.users$.pipe(
      combineLatestWith(observeSignal(this.rolesData.cfGuid, this.injector)),
      filter(([_users, cfGuid]) => !!cfGuid),
      switchMap(([users, cfGuid]) => this.populateRoles(cfGuid, users)),
      distinctUntilChanged(),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    this.newRoles$ = observeSignal(this.rolesData.newRoles, this.injector).pipe(
      distinctUntilChanged(),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.loading$ = this.existingRoles$.pipe(
      combineLatestWith(this.newRoles$),
      map(([existingRoles, newRoles]) => !existingRoles || !newRoles),
      startWith(true),
    );
  }

  /**
   * Take the structure that cf stores user roles in (per user and flat) and convert into a format that's easier to use and compare with
   * (easier to access at specific levels, easier to parse pieces around)
   */
  populateRoles(cfGuid: string, selectedUsers: StUser[]): Observable<CfUserRolesSelected> {
    if (!cfGuid || !selectedUsers || selectedUsers.length === 0) {
      return observableOf({});
    }

    // The picked users are already the fully-drained StUser rows (org/space
    // role buckets carry the prefix-stripped role names per scope), so there's
    // no per-user re-fetch. Space *names* now ride in on the space buckets
    // (resolved server-side from the /v3/roles include=space block), so the
    // wizard no longer drains the whole /pp/v1/cf/spaces list — that drain was
    // the dominant cost of "Loading existing roles…". Org names still come from
    // the bounded native org list (fetchOrgNames), which deliberately bypasses
    // fetchOrgs' editability filter — display-name resolution isn't where role
    // editability belongs, and filtering would leave existingRoles$ never
    // emitting for empty/non-editable org lists.
    return this.fetchOrgNames(cfGuid).pipe(
      take(1),
      map(orgs => {
        const orgNameByGuid = new Map<string, string>(orgs.map(o => [o.guid, o.name]));
        const roles: CfUserRolesSelected = {};
        selectedUsers.forEach(user => this.populateUserRoles(user, roles, orgNameByGuid));
        return roles;
      }),
    );
  }

  private populateUserRoles(
    user: StUser,
    roles: CfUserRolesSelected,
    orgNameByGuid: Map<string, string>,
  ) {
    const mappedUser: { [orgGuid: string]: IUserPermissionInOrg, } = {};
    const orgRoles = orgRolesFromStUser(user, orgNameByGuid);
    const spaceRoles = spaceRolesFromStUser(user, orgNameByGuid);
    // ... populate org roles ...
    orgRoles.forEach(org => {
      mappedUser[org.orgGuid] = {
        ...org,
        spaces: {}
      };
    });
    // ... and for each space, populate space roles
    spaceRoles.forEach(space => {
      if (!mappedUser[space.orgGuid]) {
        mappedUser[space.orgGuid] = createDefaultOrgRoles(space.orgGuid, space.orgName);
      }
      const orgEntry = mappedUser[space.orgGuid];
      if (!space.orgName) {
        space.orgName = orgEntry.name;
      }
      // Both construction paths above (the org-roles loop and
      // createDefaultOrgRoles) initialise `spaces` to {}; guard so TS sees it.
      if (!orgEntry.spaces) {
        orgEntry.spaces = {};
      }
      orgEntry.spaces[space.spaceGuid] = {
        ...space
      };
    });
    roles[user.guid] = mappedUser;
  }

  /**
   * Create a collection of role `change` items representing the diff between existing roles and newly selected roles.
   */
  createRolesDiff(orgGuid: string): Observable<CfRoleChange[]> {
    return this.existingRoles$.pipe(
      combineLatestWith(
        this.newRoles$,
        this.users$,
      ),
      take(1),
      map(([existingRoles, newRoles, pickedUsers]) => {
        const changes: CfRoleChange[] = [];
        // For each user, loop through the new roles and compare with any existing. If there's a diff, add it to a changes collection to be
        // returned
        pickedUsers.forEach(user => {
          changes.push(...this.createRolesUserDiff(existingRoles, newRoles, changes, user, orgGuid));
        });
        this.rolesData.setChanges(changes);
        return changes;
      })
    );
  }

  private createRolesUserDiff(
    existingRoles: CfUserRolesSelected,
    newRoles: IUserPermissionInOrg,
    changes: CfRoleChange[],
    user: StUser,
    orgGuid: string
  ): CfRoleChange[] {
    const existingUserRoles = existingRoles[user.guid] || {};
    const newChanges: CfRoleChange[] = [];

    // Compare org roles
    const existingOrgRoles = existingUserRoles[orgGuid] || createDefaultOrgRoles(orgGuid, newRoles.name);
    newChanges.push(...this.comparePermissions({
      userGuid: user.guid,
      orgGuid,
      orgName: newRoles.name,
    },
      existingOrgRoles.permissions, newRoles.permissions));

    // Compare space roles
    const newSpaces = newRoles.spaces;
    const existingSpaces = existingOrgRoles.spaces;
    if (!newSpaces) {
      return newChanges;
    }
    Object.keys(newSpaces).forEach(spaceGuid => {
      const newSpace = newSpaces[spaceGuid];
      const oldSpace = (existingSpaces && existingSpaces[spaceGuid]) ||
        createDefaultSpaceRoles(orgGuid, newRoles.name, spaceGuid, newSpace.name);
      newChanges.push(...this.comparePermissions({
        userGuid: user.guid,
        orgGuid,
        orgName: newRoles.name,
        spaceGuid,
        spaceName: newSpace.name,
      },
        oldSpace.permissions, newSpace.permissions));
    });

    return newChanges;
  }

  // V2-shape adapter — manage-users UI was written against ngrx EntityInfo /
  // APIResource<IOrganization>. Bridging the native StOrg payload into that
  // shape here keeps the UI files unchanged; a future cleanup can lift the
  // native shape through the consumers.
  fetchOrg(cfGuid: string, orgGuid: string): Observable<EntityInfo<APIResource<IOrganization> | null>> {
    const fetching: EntityInfo<APIResource<IOrganization> | null> = {
      entity: null,
      entityRequestInfo: {
        fetching: true,
        error: false,
        deleting: { busy: false, deleted: false, error: false, message: '' },
      } as any,
    };
    return this.http.get<StOrgDetail>(`/pp/v1/cf/org/${cfGuid}/${orgGuid}`).pipe(
      map(detail => ({
        entity: adaptOrgToApiResource(detail),
        entityRequestInfo: {
          fetching: false,
          error: false,
          deleting: { busy: false, deleted: false, error: false, message: '' },
        } as any,
      }) as EntityInfo<APIResource<IOrganization> | null>),
      startWith(fetching),
      catchError(() => of({
        entity: null,
        entityRequestInfo: {
          fetching: false,
          error: true,
          deleting: { busy: false, deleted: false, error: false, message: '' },
        } as any,
      } as EntityInfo<APIResource<IOrganization> | null>)),
    );
  }

  fetchOrgEntity(cfGuid: string, orgGuid: string): Observable<APIResource<IOrganization>> {
    return this.fetchOrg(cfGuid, orgGuid).pipe(
      filter((entityInfo): entityInfo is EntityInfo<APIResource<IOrganization>> => !!entityInfo.entity),
      map(entityInfo => entityInfo.entity),
    );
  }

  /**
   * Orgs the connected user can edit roles in, sorted by name. A failed fetch
   * errors (so the caller can say why there are no orgs) and is not cached:
   * shareReplay resets on error, so the next subscriber fetches again. A
   * successful result is cached for this service instance. The filter needs
   * the connected user's roles, so the orgs wait for them; an empty list
   * without them is a failure too.
   */
  fetchOrgs(cfGuid: string): Observable<APIResource<IOrganization>[]> {
    if (!this.cfOrgs[cfGuid]) {
      const orgs$ = this.http.get<{ resources: StOrg[]; totalResults: number }>(
        `/pp/v1/cf/orgs/${cfGuid}?per_page=500&enrich=none`,
      ).pipe(
        map(resp => (resp?.resources ?? []).map(adaptOrgToApiResource)),
        combineLatestWith(this.currentUserRolesSettled(cfGuid)),
        map(([orgs]) => orgs),
      );
      this.cfOrgs[cfGuid] = CfRolesService.filterEditableOrgOrSpace<IOrganization>(this.userPerms, true, orgs$, cfGuid).pipe(
        map(orgs => {
          if (!orgs.length && !this.currentUserRoles.cfEndpointRolesState(cfGuid)()?.state.initialised) {
            throw new Error('The roles of the connected user could not be read');
          }
          return orgs.sort((a, b) => naturalCompare(a.entity.name, b.entity.name));
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.cfOrgs[cfGuid];
  }

  /**
   * Emits once the connected user's roles have loaded or failed to load, then
   * completes. Roles that failed before are read again first.
   */
  private currentUserRolesSettled(cfGuid: string): Observable<unknown> {
    return defer(() => {
      const roles = this.currentUserRoles.cfEndpointRolesState(cfGuid);
      const failed = () => {
        const state = roles()?.state;
        return !!state && !state.initialised && state.error && !state.fetching;
      };
      if (failed()) {
        void fetchCfUserRolesForEndpoint(this.currentUserRoles, this.http, { guid: cfGuid });
      }
      return observeSignal(computed(() => !!roles()?.state.initialised || failed()), this.injector).pipe(
        filter(settled => settled),
        take(1),
      );
    });
  }

  /**
   * Native org list used purely as a guid→name lookup when mapping a user's
   * StUser org-role buckets into the wizard's `existingRoles` shape. Unlike
   * fetchOrgs this is not editable-filtered (and so always emits) — it only
   * supplies display names; role editability is enforced downstream where the
   * changes are applied.
   */
  private fetchOrgNames(cfGuid: string): Observable<StOrg[]> {
    if (!this.cfOrgNames[cfGuid]) {
      this.cfOrgNames[cfGuid] = this.drainCfList<StOrg>(`/pp/v1/cf/orgs/${cfGuid}`, '&enrich=none').pipe(
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    // Recover outside the cache: this call still resolves (without names),
    // and the next call fetches again instead of replaying the failure.
    return this.cfOrgNames[cfGuid].pipe(
      catchError(() => of([] as StOrg[])),
    );
  }

  // Drains EVERY page of a native /pp/v1/cf list endpoint into one array. The
  // native handler is a single-CAPI-page passthrough (forwards per_page/page),
  // so a name lookup must page through all results — a single per_page=500 call
  // would silently miss orgs/spaces past the first 500 on large foundations.
  //
  // Two strategies depending on the response envelope:
  //
  // 1. totalResults present (e.g. orgs endpoint): compute totalPages from it,
  //    fan out remaining pages at concurrency 4 (fast path, mirrors
  //    EndpointDataService / CfUsersPagedDataService drains).
  //
  // 2. totalResults absent (e.g. spaces endpoint): paginate sequentially using
  //    expand until a page returns fewer than perPage resources (short-page
  //    sentinel), accumulating all resources across pages. This avoids the
  //    truncation bug where lack of totalResults caused page-count=1 and only
  //    the first 500 spaces were returned on large foundations (>500 spaces).
  private drainCfList<T>(urlBase: string, extraParams = ''): Observable<T[]> {
    const perPage = 500;
    const fetchPage = (page: number) =>
      this.http.get<{ resources: T[]; totalResults?: number }>(`${urlBase}?per_page=${perPage}&page=${page}${extraParams}`).pipe(
        map(resp => ({ resources: resp?.resources ?? [], totalResults: resp?.totalResults })),
      );
    return fetchPage(1).pipe(
      switchMap(first => {
        if (first.totalResults !== undefined) {
          // Fast path: totalResults present — compute pages and fan out.
          const totalPages = Math.max(1, Math.ceil(first.totalResults / perPage));
          if (totalPages <= 1) {
            return of(first.resources);
          }
          const rest = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
          return from(rest).pipe(
            mergeMap(page => fetchPage(page).pipe(map(r => r.resources)), 4),
            reduce((acc, res) => [...acc, ...res], [...first.resources]),
          );
        }

        // Slow path: totalResults absent — expand pages until a short page.
        // expand() recursively subscribes to the returned observable; returning
        // EMPTY stops the recursion. State carries { page, resources } for the
        // current page so reduce can accumulate across all emitted states.
        type PageState = { page: number; resources: T[] };
        const seed: PageState = { page: 1, resources: first.resources };
        return of(seed).pipe(
          expand(state =>
            state.resources.length < perPage
              ? EMPTY
              : fetchPage(state.page + 1).pipe(
                  map(resp => ({ page: state.page + 1, resources: resp.resources })),
                ),
          ),
          reduce((acc: T[], state: PageState) => [...acc, ...state.resources], []),
        );
      }),
    );
  }

  /**
   * Public guid→name list of the spaces belonging to a single org, sorted by
   * name. Used by the Add User dialog's role picker to render space-role
   * checkboxes for the chosen org. Reuses the cached native space drain (not
   * editable-filtered — grant editability is enforced when changes are
   * applied), so callers get spaces without the wizard's StUser-mapping coupling.
   */
  fetchSpacesForOrg(cfGuid: string, orgGuid: string): Observable<{ guid: string; name: string }[]> {
    // Fetch ONLY this org's spaces server-side (jetstream getNativeOrgSpaces →
    // /v3/spaces?organization_guids={org}) instead of draining the whole
    // endpoint's spaces and filtering client-side. Cached per org and shared
    // (no refCount) so the role-assignment widget never re-drains on re-expand.
    const key = `${cfGuid}:${orgGuid}`;
    if (!this.cfOrgSpaces[key]) {
      this.cfOrgSpaces[key] = this.drainCfList<StSpace>(`/pp/v1/cf/org/${cfGuid}/${orgGuid}/spaces`).pipe(
        map(spaces => spaces
          .map(s => ({ guid: s.guid, name: s.name }))
          .sort((a, b) => naturalCompare(a.name, b.name))),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.cfOrgSpaces[key];
  }

  /**
   * Compare a set of org or space permissions and return the differences
   */
  private comparePermissions(
    template: Omit<CfRoleChange, 'add' | 'role'>,
    oldPerms: UserRoleInOrg | UserRoleInSpace,
    newPerms: UserRoleInOrg | UserRoleInSpace)
    : CfRoleChange[] {
    const changes: CfRoleChange[] = [];
    Object.keys(oldPerms).forEach(permKey => {
      if (newPerms[permKey] === undefined) {
        // Skip this, the user hasn't set it
        return;
      }
      if (!!oldPerms[permKey] !== !!newPerms[permKey]) {
        changes.push({
          ...template,
          add: !!newPerms[permKey],
          role: permKey as OrgUserRoleNames | SpaceUserRoleNames
        });
      }
    });
    return changes;

  }

}
