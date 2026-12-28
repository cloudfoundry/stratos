import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { describe, it, expect, beforeEach } from 'vitest';
import { EMPTY, Observable, of, Subject, throwError } from 'rxjs';

import { CurrentUserPermissionsService } from '../../../../../core/src/core/permissions/current-user-permissions.service';
import { CfRolesService } from '../../../features/cf/users/manage-users/cf-roles.service';

import { CfCurrentUserPermissions } from '../../../user-permissions/cf-user-permissions-checkers';
import { OrgUserRoleNames, SpaceUserRoleNames } from '../../../store/types/cf-user.types';
import { CfRoleChange } from '../../../store/types/users-roles.types';
import { StUser } from '../../../services/endpoint-data/stratos-types';
import { diffToChanges } from './role-tristate';

import { RoleAssignmentComponent, ROLE_ASSIGNMENT_VIEW_MODE_KEY } from './role-assignment.component';
import { provideRoleAssignmentTestDeps, RoleAssignmentTestCfg } from './role-assignment.test-deps';

// Minimal StUser factory
function makeUser(guid: string): StUser {
  return { guid, username: `user-${guid}`, cnsiGuid: 'cf1', orgRoles: [], spaceRoles: [] };
}

// Minimal APIResource<IOrganization> factory
function makeOrg(guid: string, name: string) {
  return { metadata: { guid, created_at: '', updated_at: '', url: '' }, entity: { name } };
}

describe('RoleAssignmentComponent', () => {
  const cfGuid = 'cf1';
  const o1 = makeOrg('o1', 'Org One');
  const o2 = makeOrg('o2', 'Org Two');
  const space1 = { guid: 's1', name: 'Space One' };

  /** Default harness cfg: two orgs, one space under o1, o1 permitted, o2 not. */
  const defaultCfg: RoleAssignmentTestCfg = {
    orgs: [
      { guid: 'o1', name: 'Org One' },
      { guid: 'o2', name: 'Org Two' },
    ],
    spacesByOrg: {
      o1: [{ guid: 's1', name: 'Space One' }],
      o2: [],
    },
    // org-level: o1 allowed, o2 not; space-level: all denied by default
    permissions: (perm, _cf, org) =>
      perm === CfCurrentUserPermissions.ORGANIZATION_CHANGE_ROLES && org === 'o1',
  };

  // setViewMode persists to localStorage; clear it so a prior test's choice
  // doesn't leak into the next instance's initial view mode.
  beforeEach(() => {
    try { localStorage.removeItem(ROLE_ASSIGNMENT_VIEW_MODE_KEY); } catch { /* storage disabled */ }
  });

  async function setup(cfg: RoleAssignmentTestCfg = defaultCfg): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [RoleAssignmentComponent],
      providers: [
        provideZonelessChangeDetection(),
        ...provideRoleAssignmentTestDeps(cfg),
      ],
    }).compileComponents();
  }

  /** Default harness, but with fetchOrgs (and optionally fetchSpacesForOrg) driven by the test. */
  async function setupFetchOrgs(
    fetchOrgs: () => Observable<unknown>,
    fetchSpacesForOrg: () => Observable<unknown> = () => of([]),
  ): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [RoleAssignmentComponent],
      providers: [
        provideZonelessChangeDetection(),
        ...provideRoleAssignmentTestDeps(defaultCfg),
        { provide: CfRolesService, useValue: { fetchOrgs, fetchSpacesForOrg } },
      ],
    }).compileComponents();
  }

  function orgSection(fixture: ComponentFixture<RoleAssignmentComponent>, orgGuid: string): HTMLElement {
    return fixture.nativeElement.querySelector(`[data-org="${orgGuid}"]`);
  }

  function picker(fixture: ComponentFixture<RoleAssignmentComponent>): HTMLElement {
    return fixture.nativeElement.querySelector('[data-testid="org-picker"]');
  }

  const serverError = () => throwError(() => new HttpErrorResponse({ status: 503, statusText: 'Service Unavailable' }));

  async function createFixture(): Promise<ComponentFixture<RoleAssignmentComponent>> {
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    await fixture.whenStable();
    return fixture;
  }

  it('follows an org check that answers after the orgs load', async () => {
    const o2Check = signal(false);
    await TestBed.configureTestingModule({
      imports: [RoleAssignmentComponent],
      providers: [
        provideZonelessChangeDetection(),
        ...provideRoleAssignmentTestDeps(defaultCfg),
        {
          provide: CurrentUserPermissionsService,
          useValue: { can: (_perm: unknown, _cf: string, org?: string) => org === 'o2' ? o2Check : signal(true) },
        },
      ],
    }).compileComponents();
    const component = (await createFixture()).componentInstance;

    expect(component.canEditOrg('o2')).toBe(false);
    // The roles land after the orgs did.
    o2Check.set(true);
    expect(component.canEditOrg('o2')).toBe(true);
  });

  it('picker shows all orgs that fetchOrgs returned (fetchOrgs owns the broadened filter)', async () => {
    // The widget trusts fetchOrgs to return only orgs the user can act on.
    // allowedOrgs must NOT re-narrow by org-level edit permission — that would
    // exclude space-manager-only users (the dead-end bug).
    // Default cfg: ORGANIZATION_CHANGE_ROLES true only for o1, but fetchOrgs returns both.
    await setup();
    const fixture = await createFixture();

    const component = fixture.componentInstance;
    // Both o1 and o2 must appear in the picker (fetchOrgs result is the source of truth).
    expect(component.allowedOrgs()).toEqual([o1, o2]);
    // canEditOrg reflects org-level only: o1=true, o2=false
    expect(component.canEditOrg('o1')).toBe(true);
    expect(component.canEditOrg('o2')).toBe(false);
  });

  it('space-manager-only user: org cells disabled, their space cell enabled', async () => {
    // Scenario: user is space manager of 'spaceA' in orgX, but NOT org manager of orgX.
    // Expected: canEditOrg(orgX)=false, canChangeSpaceRoles(orgX,'spaceA')=true,
    //           canChangeSpaceRoles(orgX,'spaceB')=false.
    await setup({
      orgs: [{ guid: 'orgX', name: 'Org X' }],
      spacesByOrg: {
        orgX: [
          { guid: 'spaceA', name: 'Space A' },
          { guid: 'spaceB', name: 'Space B' },
        ],
      },
      permissions: (perm, _cf, _org, spaceGuid) =>
        perm === CfCurrentUserPermissions.SPACE_CHANGE_ROLES && spaceGuid === 'spaceA',
    });

    const orgX = makeOrg('orgX', 'Org X');

    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // Org cell gating: only org-level permission (false for orgX)
    expect(component.canEditOrg('orgX')).toBe(false);

    // Pick the org to trigger space loading + per-space permission resolution
    component.pickOrg(orgX);
    await fixture.whenStable();

    // Space-level permission resolved per-space
    expect(component.canChangeSpaceRoles('orgX', 'spaceA')).toBe(true);
    expect(component.canChangeSpaceRoles('orgX', 'spaceB')).toBe(false);
  });

  it('materializes a picked org as an accordion section with org + space roles', async () => {
    await setup();
    const fixture = await createFixture();

    const component = fixture.componentInstance;

    // Pick o1
    component.pickOrg(o1);
    await fixture.whenStable();

    // Should have o1 in picked orgs
    expect(component.pickedOrgs()).toEqual([o1]);

    // Spaces were loaded for o1 (verified by checking component state)
    expect(component.spacesFor('o1')).toEqual([space1]);

    // Template: 4 org-role cells
    const orgRoleCells = fixture.debugElement.queryAll(By.css('[data-testid="org-role-cell"]'));
    expect(orgRoleCells.length).toBe(4);

    // Template: 4 space-role cells (incl Supporter) for s1
    const spaceRoleCells = fixture.debugElement.queryAll(By.css('[data-testid="space-role-cell"]'));
    expect(spaceRoleCells.length).toBe(4);
  });

  it('pre-seeds and locks the org when lockedOrg is set', async () => {
    await setup();
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('lockedOrg', { guid: 'o1', name: 'Org One' });
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // pickedOrgs seeded with lockedOrg
    expect(component.pickedOrgs().length).toBe(1);
    expect(component.pickedOrgs()[0].metadata.guid).toBe('o1');

    // multi-select picker is hidden
    const picker = fixture.debugElement.query(By.css('[data-testid="org-picker"]'));
    expect(picker).toBeNull();
  });

  it('lists only the locked space when the wizard opens at space scope', async () => {
    await setup({
      ...defaultCfg,
      spacesByOrg: {
        o1: [{ guid: 's1', name: 'Space One' }, { guid: 's2', name: 'Space Two' }],
        o2: [],
      },
    });
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('lockedOrg', { guid: 'o1', name: 'Org One' });
    fixture.componentRef.setInput('lockedSpaceGuid', 's2');
    await fixture.whenStable();

    expect(fixture.componentInstance.filteredSpacesFor('o1').map(s => s.guid)).toEqual(['s2']);
  });

  it('names the locked org in a change when the org list loads after the widget', async () => {
    // The wizard opens at org scope before the org's name or the org list
    // has arrived, so the widget first seeds a placeholder with no name.
    const orgs$ = new Subject<unknown>();
    await setupFetchOrgs(() => orgs$);
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [makeUser('u1')]);
    fixture.componentRef.setInput('baseline', {});
    fixture.componentRef.setInput('lockedOrg', { guid: 'o1', name: '' });
    await fixture.whenStable();
    const component = fixture.componentInstance;
    const emitted: CfRoleChange[][] = [];
    component.changeSet.subscribe((v: CfRoleChange[]) => emitted.push(v));

    orgs$.next([o1, o2]);
    await fixture.whenStable();
    component.onToggleOrgRole(component.pickedOrgs()[0], OrgUserRoleNames.MANAGER, true);
    await fixture.whenStable();

    expect(emitted[emitted.length - 1][0].orgName).toBe('Org One');
  });

  it('emits a changeSet diff when a role cell is toggled', async () => {
    await setup();
    const user = makeUser('u1');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [user]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;

    const emitted: CfRoleChange[][] = [];
    component.changeSet.subscribe((v: CfRoleChange[]) => emitted.push(v));

    // Pick o1 then toggle Manager
    component.pickOrg(o1);
    await fixture.whenStable();

    component.onToggleOrgRole(o1, OrgUserRoleNames.MANAGER, true);
    await fixture.whenStable();

    expect(emitted.length).toBeGreaterThan(0);
    const lastEmit = emitted[emitted.length - 1];
    expect(lastEmit.length).toBe(1);
    expect(lastEmit[0].userGuid).toBe('u1');
    expect(lastEmit[0].orgGuid).toBe('o1');
    expect(lastEmit[0].role).toBe(OrgUserRoleNames.MANAGER);
    expect(lastEmit[0].add).toBe(true);
  });

  it('collapse does not drop selection edits — state survives toggle', async () => {
    // I1: Prove that collapsing an org accordion never mutates the selection signal.
    await setup();
    const user = makeUser('u1');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [user]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // Pick o1 (also expands it) and toggle Manager
    component.pickOrg(o1);
    await fixture.whenStable();

    const emitted: CfRoleChange[][] = [];
    component.changeSet.subscribe((v: CfRoleChange[]) => emitted.push(v));

    component.onToggleOrgRole(o1, OrgUserRoleNames.MANAGER, true);
    await fixture.whenStable();

    // Capture the changeSet after toggle
    const changeSetBeforeCollapse = emitted[emitted.length - 1];
    expect(changeSetBeforeCollapse.length).toBe(1);
    expect(changeSetBeforeCollapse[0].role).toBe(OrgUserRoleNames.MANAGER);

    // Collapse the org section (same path the template button uses)
    expect(component.isExpanded('o1')).toBe(true);
    component.toggleExpanded('o1');
    await fixture.whenStable();
    expect(component.isExpanded('o1')).toBe(false);

    // Re-expand
    component.toggleExpanded('o1');
    await fixture.whenStable();
    expect(component.isExpanded('o1')).toBe(true);

    // (a) selection() still contains the toggled Manager role
    const selAfter = component['selection']();
    expect(selAfter['o1']?.orgRoles[OrgUserRoleNames.MANAGER]).toBe(true);

    // (b) A fresh diffToChanges from current selection matches the pre-collapse emit
    const freshChanges = diffToChanges([user], {}, selAfter);
    expect(freshChanges.length).toBe(changeSetBeforeCollapse.length);
    expect(freshChanges[0].role).toBe(changeSetBeforeCollapse[0].role);
    expect(freshChanges[0].add).toBe(changeSetBeforeCollapse[0].add);
  });

  it('isOrgUserDisabled recomputes reactively when baseline changes via setInput', async () => {
    // Prove that orgUserDisabledMap is a reactive computed that re-runs when baseline changes.
    // Start: user u1, empty baseline → org-user NOT disabled.
    // After: inject a baseline with a space-developer role for s1 → org-user BECOMES disabled.
    await setup();
    const user = makeUser('u1');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [user]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // Pick o1 so spaces are loaded (space s1 is available via cfg)
    component.pickOrg(o1);
    await fixture.whenStable();

    // Initially no roles in baseline → org-user should NOT be disabled
    expect(component.isOrgUserDisabled('o1')).toBe(false);

    // Now push a baseline where user u1 already has space-developer on s1.
    // CfUserRolesSelected = { [userGuid]: { [orgGuid]: IUserPermissionInOrg } }
    // This means the org-user auto-disable rule should fire.
    const baselineWithSpaceRole = {
      [user.guid]: {
        o1: {
          name: 'Org One',
          orgGuid: 'o1',
          permissions: { managers: false, billing_managers: false, auditors: false, users: false },
          spaces: {
            s1: {
              name: 'Space One',
              orgGuid: 'o1',
              orgName: 'Org One',
              spaceGuid: 's1',
              permissions: { managers: false, developers: true, auditors: false, supporters: false },
            },
          },
        },
      },
    };
    fixture.componentRef.setInput('baseline', baselineWithSpaceRole);
    await fixture.whenStable();

    // The computed orgUserDisabledMap must have re-run; org-user is now disabled
    expect(component.isOrgUserDisabled('o1')).toBe(true);
  });

  it('exposes role defs derived from the registry in the established order', async () => {
    await setup();
    const fixture = await createFixture();
    const component = fixture.componentInstance;

    expect(component.orgRoleDefs.map(d => d.label)).toEqual(['Manager', 'Auditor', 'Billing Manager', 'User']);
    expect(component.orgRoleDefs.map(d => d.name)).toEqual([
      OrgUserRoleNames.MANAGER,
      OrgUserRoleNames.AUDITOR,
      OrgUserRoleNames.BILLING_MANAGERS,
      OrgUserRoleNames.USER,
    ]);
    expect(component.spaceRoleDefs.map(d => d.label)).toEqual(['Manager', 'Auditor', 'Developer', 'Supporter']);
    expect(component.spaceRoleDefs.map(d => d.name)).toEqual([
      SpaceUserRoleNames.MANAGER,
      SpaceUserRoleNames.AUDITOR,
      SpaceUserRoleNames.DEVELOPER,
      SpaceUserRoleNames.SUPPORTER,
    ]);
  });

  it('roleCountForOrg counts checked org and space roles', async () => {
    await setup();
    const user = makeUser('u1');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [user]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // Pick o1 so spaces are loaded (space s1 from the cfg)
    component.pickOrg(o1);
    await fixture.whenStable();

    // Initially no roles set
    expect(component.roleCountForOrg('o1')).toBe(0);

    // Toggle one org role (Manager) and one space role (Developer in s1);
    // the space role also ticks org User.
    component.onToggleOrgRole(o1, OrgUserRoleNames.MANAGER, true);
    component.onToggleSpaceRole(o1, { guid: 's1', name: 'Space One' }, SpaceUserRoleNames.DEVELOPER, true);
    await fixture.whenStable();

    expect(component.roleCountForOrg('o1')).toBe(3);
  });

  it('a space role also adds the org User role the user does not hold', async () => {
    await setup();
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [makeUser('u1')]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;
    const emitted: CfRoleChange[][] = [];
    component.changeSet.subscribe((v: CfRoleChange[]) => emitted.push(v));
    component.pickOrg(o1);
    await fixture.whenStable();

    component.onToggleSpaceRole(o1, { guid: 's1', name: 'Space One' }, SpaceUserRoleNames.DEVELOPER, true);
    await fixture.whenStable();

    const changes = emitted[emitted.length - 1].map(c => `${c.add ? '+' : '-'}${c.role}@${c.spaceGuid ?? c.orgGuid}`);
    expect(changes.sort()).toEqual([`+${SpaceUserRoleNames.DEVELOPER}@s1`, `+${OrgUserRoleNames.USER}@o1`].sort());
    expect(component.checkedForOrg('o1', OrgUserRoleNames.USER)).toBe(true);
  });

  it('removing a space role leaves the org User role alone', async () => {
    await setup();
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [makeUser('u1')]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;
    component.pickOrg(o1);
    await fixture.whenStable();

    component.onToggleSpaceRole(o1, { guid: 's1', name: 'Space One' }, SpaceUserRoleNames.DEVELOPER, false);
    await fixture.whenStable();

    expect(component.checkedForOrg('o1', OrgUserRoleNames.USER)).toBe(false);
  });

  describe('org User handling', () => {
    const s1 = { guid: 's1', name: 'Space One' };

    async function widget(inputs: Record<string, unknown> = {}) {
      await setup();
      const fixture = TestBed.createComponent(RoleAssignmentComponent);
      fixture.componentRef.setInput('cfGuid', cfGuid);
      fixture.componentRef.setInput('users', [makeUser('u1')]);
      fixture.componentRef.setInput('baseline', {});
      for (const [k, v] of Object.entries(inputs)) {
        fixture.componentRef.setInput(k, v);
      }
      await fixture.whenStable();
      const component = fixture.componentInstance;
      const emitted: CfRoleChange[][] = [];
      component.changeSet.subscribe((v: CfRoleChange[]) => emitted.push(v));
      component.pickOrg(o1);
      await fixture.whenStable();
      const last = () => (emitted[emitted.length - 1] ?? []).map(c => `${c.add ? '+' : '-'}${c.role}@${c.spaceGuid ?? c.orgGuid}`);
      return { fixture, component, last };
    }

    it('remove mode: ticking a space role does not imply the org User role', async () => {
      const { fixture, component, last } = await widget({ removeMode: true });

      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, true);
      await fixture.whenStable();

      expect(last()).toEqual([`+${SpaceUserRoleNames.DEVELOPER}@s1`]);
      expect(component.checkedForOrg('o1', OrgUserRoleNames.USER)).toBe(false);
      expect(component.isOrgUserDisabled('o1')).toBe(false);
    });

    it('unticking the only space role drops the org User role it implied', async () => {
      const { fixture, component, last } = await widget();

      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, true);
      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, false);
      await fixture.whenStable();

      expect(last()).toEqual([]);
      expect(component.checkedForOrg('o1', OrgUserRoleNames.USER)).toBe(false);
    });

    it('keeps the implied org User role while another space role is ticked', async () => {
      const { fixture, component, last } = await widget();

      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, true);
      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.MANAGER, true);
      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, false);
      await fixture.whenStable();

      expect(last().sort()).toEqual([`+${SpaceUserRoleNames.MANAGER}@s1`, `+${OrgUserRoleNames.USER}@o1`].sort());
    });

    it('keeps an org User role the user ticked themselves', async () => {
      const { fixture, component, last } = await widget();

      component.onToggleOrgRole(o1, OrgUserRoleNames.USER, true);
      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, true);
      component.onToggleSpaceRole(o1, s1, SpaceUserRoleNames.DEVELOPER, false);
      await fixture.whenStable();

      expect(last()).toEqual([`+${OrgUserRoleNames.USER}@o1`]);
    });

    it('space scope: a role held in another space of the org still disables org User', async () => {
      await setup({
        ...defaultCfg,
        spacesByOrg: { o1: [s1, { guid: 's2', name: 'Space Two' }], o2: [] },
      });
      const fixture = TestBed.createComponent(RoleAssignmentComponent);
      fixture.componentRef.setInput('cfGuid', cfGuid);
      fixture.componentRef.setInput('users', [makeUser('u1')]);
      fixture.componentRef.setInput('lockedOrg', { guid: 'o1', name: 'Org One' });
      fixture.componentRef.setInput('lockedSpaceGuid', 's2');
      fixture.componentRef.setInput('baseline', {
        u1: {
          o1: {
            name: 'Org One',
            orgGuid: 'o1',
            permissions: { managers: false, billing_managers: false, auditors: false, users: true },
            spaces: {
              s1: {
                name: 'Space One',
                orgGuid: 'o1',
                orgName: 'Org One',
                spaceGuid: 's1',
                permissions: { managers: false, developers: true, auditors: false, supporters: false },
              },
            },
          },
        },
      });
      await fixture.whenStable();

      expect(fixture.componentInstance.filteredSpacesFor('o1').map(s => s.guid)).toEqual(['s2']);
      expect(fixture.componentInstance.isOrgUserDisabled('o1')).toBe(true);
    });
  });

  it('roleCountForOrg returns 1 for a single checked role', async () => {
    await setup();
    const user = makeUser('u1');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [user]);
    fixture.componentRef.setInput('baseline', {});
    await fixture.whenStable();

    const component = fixture.componentInstance;

    component.pickOrg(o1);
    await fixture.whenStable();

    component.onToggleOrgRole(o1, OrgUserRoleNames.AUDITOR, true);
    await fixture.whenStable();

    expect(component.roleCountForOrg('o1')).toBe(1);
  });

  it('filters spaces within a section', async () => {
    await setup({
      orgs: [
        { guid: 'o1', name: 'Org One' },
        { guid: 'o2', name: 'Org Two' },
      ],
      spacesByOrg: {
        o1: [
          { guid: 's1', name: 'Alpha Space' },
          { guid: 's2', name: 'Beta Space' },
        ],
        o2: [],
      },
    });
    const fixture = await createFixture();

    const component = fixture.componentInstance;
    component.pickOrg(o1);
    await fixture.whenStable();

    // Apply filter
    component.setSpaceFilter('o1', 'Alpha');
    await fixture.whenStable();

    const filtered = component.filteredSpacesFor('o1');
    expect(filtered.length).toBe(1);
    expect(filtered[0].name).toBe('Alpha Space');
  });

  it('names the org search and space filter fields', async () => {
    await setup();
    const fixture = await createFixture();

    const search = picker(fixture).querySelector('input[type="text"]');
    expect(search?.getAttribute('aria-label')).toBe('Search organizations');

    fixture.componentInstance.pickOrg(o1);
    await fixture.whenStable();
    const filter = orgSection(fixture, 'o1')?.querySelector('input.role-assignment__space-search');
    expect(filter).toBeTruthy();
    expect(filter!.getAttribute('aria-label')).toBe('Filter spaces in Org One');
  });

  // ── New behavior tests (Phase 4 role-widget additions) ─────────────────────

  it('A: seeds pickedOrgs from baseline on init (collapsed, not o3)', async () => {
    // Harness has o1, o2, o3; baseline covers o1 and o2 only.
    await setup({
      orgs: [
        { guid: 'o1', name: 'Org One' },
        { guid: 'o2', name: 'Org Two' },
        { guid: 'o3', name: 'Org Three' },
      ],
      spacesByOrg: { o1: [], o2: [], o3: [] },
    });

    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('baseline', {
      user1: {
        o1: { name: 'o1', orgGuid: 'o1', permissions: { managers: false, billing_managers: false, auditors: false, users: true } },
        o2: { name: 'o2', orgGuid: 'o2', permissions: { managers: false, billing_managers: false, auditors: false, users: true } },
      },
    });
    await fixture.whenStable();

    const component = fixture.componentInstance;
    const guids = component.pickedOrgs().map(o => o.metadata.guid);

    // o1 and o2 must be seeded; o3 must NOT be included
    expect(guids).toContain('o1');
    expect(guids).toContain('o2');
    expect(guids).not.toContain('o3');

    // Seeded orgs are collapsed (not expanded)
    expect(component.isExpanded('o1')).toBe(false);
    expect(component.isExpanded('o2')).toBe(false);
  });

  it('A: baseline seed is a no-op when lockedOrg is set', async () => {
    // When lockedOrg is present the baseline seeding effect short-circuits.
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }],
      spacesByOrg: { o1: [] },
    });

    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('lockedOrg', { guid: 'o1', name: 'Org One' });
    fixture.componentRef.setInput('baseline', {
      user1: {
        o1: { name: 'o1', orgGuid: 'o1', permissions: { managers: false, billing_managers: false, auditors: false, users: true } },
      },
    });
    await fixture.whenStable();

    const component = fixture.componentInstance;
    // lockedOrg path seeds o1; the baseline-seeding effect must not run
    expect(component.pickedOrgs().length).toBe(1);
    expect(component.pickedOrgs()[0].metadata.guid).toBe('o1');
    // lockedOrg is always expanded
    expect(component.isExpanded('o1')).toBe(true);
  });

  it('B: roleCountForOrg counts baseline org + space roles without loading spaces', async () => {
    // Baseline has 1 org role (users) + 1 space role (developers) for o1/s1.
    // roleCountForOrg must return 2 WITHOUT having expanded the org (i.e. spacesFor('o1')===[]).
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }],
      spacesByOrg: { o1: [{ guid: 's1', name: 'Space One' }] },
    });

    const user = makeUser('u1');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [user]);
    fixture.componentRef.setInput('baseline', {
      u1: {
        o1: {
          name: 'Org One',
          orgGuid: 'o1',
          permissions: { managers: false, billing_managers: false, auditors: false, users: true },
          spaces: {
            s1: {
              name: 'Space One',
              orgGuid: 'o1',
              orgName: 'Org One',
              spaceGuid: 's1',
              permissions: { managers: false, developers: true, auditors: false, supporters: false },
            },
          },
        },
      },
    });
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // Spaces should NOT have been loaded (no expand triggered)
    expect(component.spacesFor('o1')).toEqual([]);

    // Count should still be 2: 1 org role (users) + 1 space role (developers)
    expect(component.roleCountForOrg('o1')).toBe(2);
  });

  it('E: mixedRoleCountForOrg counts roles only some selected users hold', async () => {
    // Multi-user: u1 is org manager of o1, u2 is not; both are org users.
    // The shared 'users' role is counted as set; the 'managers' role is
    // indeterminate (held by one, not all) and must surface as mixed.
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }],
      spacesByOrg: { o1: [] },
    });

    const u1 = makeUser('u1');
    const u2 = makeUser('u2');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [u1, u2]);
    fixture.componentRef.setInput('baseline', {
      u1: { o1: { name: 'Org One', orgGuid: 'o1', permissions: { managers: true, billing_managers: false, auditors: false, users: true } } },
      u2: { o1: { name: 'Org One', orgGuid: 'o1', permissions: { managers: false, billing_managers: false, auditors: false, users: true } } },
    });
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // Shared role ('users') counts as set; partial role ('managers') is mixed.
    expect(component.roleCountForOrg('o1')).toBe(1);
    expect(component.mixedRoleCountForOrg('o1')).toBe(1);
  });

  it('E2: collapsed summary renders "N set · M mixed" when roles are divergent', async () => {
    // Same multi-user divergence as E; the seeded o1 summary must show both the
    // shared count and the mixed count rather than just "1 role set".
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }],
      spacesByOrg: { o1: [] },
    });

    const u1 = makeUser('u1');
    const u2 = makeUser('u2');
    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('users', [u1, u2]);
    fixture.componentRef.setInput('baseline', {
      u1: { o1: { name: 'Org One', orgGuid: 'o1', permissions: { managers: true, billing_managers: false, auditors: false, users: true } } },
      u2: { o1: { name: 'Org One', orgGuid: 'o1', permissions: { managers: false, billing_managers: false, auditors: false, users: true } } },
    });
    await fixture.whenStable();

    const summary = fixture.debugElement.query(By.css('[data-testid="org-role-summary"]'));
    expect(summary).toBeTruthy();
    expect(summary.nativeElement.textContent.replace(/\s+/g, ' ').trim()).toBe('1 set · 1 mixed');
  });

  it('F: switching to split view activates the first picked org', async () => {
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }, { guid: 'o2', name: 'Org Two' }],
      spacesByOrg: { o1: [], o2: [] },
    });
    const fixture = await createFixture();
    const c = fixture.componentInstance;

    c.pickOrg(o1);
    c.pickOrg(o2); // prepended → pickedOrgs is [o2, o1]

    expect(c.viewMode()).toBe('accordion');
    c.setViewMode('split');
    expect(c.viewMode()).toBe('split');
    expect(c.activeOrg()).toBe('o2');
  });

  it('G: switching back to accordion expands only the active org', async () => {
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }, { guid: 'o2', name: 'Org Two' }],
      spacesByOrg: { o1: [], o2: [] },
    });
    const fixture = await createFixture();
    const c = fixture.componentInstance;

    c.pickOrg(o1);
    c.pickOrg(o2);
    c.setViewMode('split');
    c.setActiveOrg('o1');
    c.setViewMode('accordion');

    expect(c.isExpanded('o1')).toBe(true);
    expect(c.isExpanded('o2')).toBe(false);
  });

  it('H: view mode initializes from the persisted localStorage choice', async () => {
    localStorage.setItem(ROLE_ASSIGNMENT_VIEW_MODE_KEY, 'split');
    await setup({ orgs: [{ guid: 'o1', name: 'Org One' }], spacesByOrg: { o1: [] } });
    const fixture = await createFixture();
    expect(fixture.componentInstance.viewMode()).toBe('split');
  });

  it('H2: setViewMode persists the choice to localStorage', async () => {
    await setup({ orgs: [{ guid: 'o1', name: 'Org One' }], spacesByOrg: { o1: [] } });
    const fixture = await createFixture();
    fixture.componentInstance.pickOrg(o1);
    fixture.componentInstance.setViewMode('split');
    await fixture.whenStable();
    expect(localStorage.getItem(ROLE_ASSIGNMENT_VIEW_MODE_KEY)).toBe('split');
  });

  it('I: split view renders a master list pane and a detail pane for the active org', async () => {
    await setup({
      orgs: [{ guid: 'o1', name: 'Org One' }, { guid: 'o2', name: 'Org Two' }],
      spacesByOrg: { o1: [], o2: [] },
    });
    const fixture = await createFixture();
    const c = fixture.componentInstance;

    c.pickOrg(o1);
    c.pickOrg(o2); // pickedOrgs [o2, o1]
    c.setViewMode('split'); // active = o2
    await fixture.whenStable();

    const list = fixture.debugElement.query(By.css('[data-testid="role-pane-list"]'));
    const detail = fixture.debugElement.query(By.css('[data-testid="role-pane-detail"]'));
    expect(list).toBeTruthy();
    expect(detail).toBeTruthy();
    // The detail pane shows the active org's 4 org-role cells.
    expect(detail.queryAll(By.css('[data-testid="org-role-cell"]')).length).toBe(4);
  });

  it('I2: the view-toggle button flips accordion ↔ split', async () => {
    await setup({ orgs: [{ guid: 'o1', name: 'Org One' }], spacesByOrg: { o1: [] } });
    const fixture = await createFixture();
    const c = fixture.componentInstance;

    c.pickOrg(o1);
    await fixture.whenStable();

    const toggle = fixture.debugElement.query(By.css('[data-testid="view-toggle"]'));
    expect(toggle).toBeTruthy();
    expect(c.viewMode()).toBe('accordion');

    toggle.nativeElement.click();
    await fixture.whenStable();
    expect(c.viewMode()).toBe('split');
  });

  it('C: pickOrg prepends — newest pick sits at index 0', async () => {
    await setup({
      orgs: [
        { guid: 'o1', name: 'Org One' },
        { guid: 'o2', name: 'Org Two' },
        { guid: 'o3', name: 'Org Three' },
      ],
      spacesByOrg: { o1: [], o2: [], o3: [] },
    });

    const o3 = makeOrg('o3', 'Org Three');
    const fixture = await createFixture();

    const component = fixture.componentInstance;

    // Pick o1 first, then o3
    component.pickOrg(o1);
    component.pickOrg(o3);
    await fixture.whenStable();

    expect(component.pickedOrgs()[0].metadata.guid).toBe('o3');
  });

  it('D: toggleExpanded lazy-loads spaces and resolves spacesLoadingFor', async () => {
    // Harness: o1 with s1. Baseline seeds o1 (collapsed). On toggleExpanded('o1')
    // the component should call fetchSpacesForOrg and populate spacesFor('o1').
    let fetchSpacesCalled = false;
    let fetchSpacesOrgGuid = '';

    await TestBed.configureTestingModule({
      imports: [RoleAssignmentComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: (await import('../../../features/cf/users/manage-users/cf-roles.service')).CfRolesService,
          useValue: {
            fetchOrgs: () =>
              of([{ metadata: { guid: 'o1', created_at: '', updated_at: '', url: '' }, entity: { name: 'Org One' } }]),
            fetchSpacesForOrg: (_cf: string, orgGuid: string) => {
              fetchSpacesCalled = true;
              fetchSpacesOrgGuid = orgGuid;
              return of([{ guid: 's1', name: 'Space One' }]);
            },
          },
        },
        {
          provide: (await import('../../../../../core/src/core/permissions/current-user-permissions.service')).CurrentUserPermissionsService,
          useValue: { can: () => signal(true) },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(RoleAssignmentComponent);
    fixture.componentRef.setInput('cfGuid', cfGuid);
    fixture.componentRef.setInput('baseline', {
      u1: {
        o1: { name: 'Org One', orgGuid: 'o1', permissions: { managers: false, billing_managers: false, auditors: false, users: true } },
      },
    });
    await fixture.whenStable();

    const component = fixture.componentInstance;

    // o1 is seeded by baseline, collapsed, spaces NOT yet loaded
    expect(component.isExpanded('o1')).toBe(false);
    expect(component.spacesFor('o1')).toEqual([]);

    // Expand o1 — should trigger lazy space load
    component.toggleExpanded('o1');
    await fixture.whenStable();

    expect(component.isExpanded('o1')).toBe(true);
    expect(fetchSpacesCalled).toBe(true);
    expect(fetchSpacesOrgGuid).toBe('o1');

    // After the synchronous of() resolves, spaces are populated and loading is cleared
    expect(component.spacesFor('o1')).toEqual([{ guid: 's1', name: 'Space One' }]);
    expect(component.spacesLoadingFor('o1')).toBe(false);
  });

  // A disabled button drops the focus it has (WCAG 2.4.3).
  it('keeps focus on an organization that is picked, and does not pick it twice', async () => {
    await setup();
    const fixture = await createFixture();
    document.body.appendChild(fixture.nativeElement);
    const org = picker(fixture).querySelector<HTMLButtonElement>('.role-assignment__org-btn')!;
    expect(org.getAttribute('aria-disabled')).toBeNull();

    org.focus();
    org.click();
    await fixture.whenStable();

    expect(org.disabled).toBe(false);
    expect(org.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(org);

    org.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.pickedOrgs()).toHaveLength(1);
  });

  // Remove leaves with the organization it removes (WCAG 2.4.3).
  it.each(['accordion', 'split'] as const)('moves focus to the search when an organization is removed (%s)', async mode => {
    await setup();
    const fixture = await createFixture();
    document.body.appendChild(fixture.nativeElement);
    fixture.componentInstance.setViewMode(mode);
    fixture.componentInstance.pickOrg(o1 as any);
    await fixture.whenStable();

    const remove = fixture.nativeElement.querySelector('button[aria-label="Remove Org One"]') as HTMLButtonElement;
    remove.focus();
    remove.click();
    await fixture.whenStable();

    expect(remove.isConnected).toBe(false);
    expect(document.activeElement).toBe(picker(fixture).querySelector('input'));
  });

  it('clears the org spinner when the org fetch completes without a value', async () => {
    await setupFetchOrgs(() => EMPTY);
    const fixture = await createFixture();

    expect(fixture.componentInstance.orgsLoading()).toBe(false);
    expect(picker(fixture).textContent).not.toContain('Loading organizations');
    expect(picker(fixture).textContent).toContain('You have no organizations where you can manage roles.');
  });

  it('shows an error and clears the spinner when the org fetch fails', async () => {
    await setupFetchOrgs(serverError);
    const fixture = await createFixture();

    expect(fixture.componentInstance.orgsLoading()).toBe(false);
    expect(picker(fixture).textContent).not.toContain('Loading organizations');
    const alert = picker(fixture).querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not load organizations');
  });

  it('retry fetches the orgs again after a failure', async () => {
    const results = [serverError(), of([o1])];
    let calls = 0;
    await setupFetchOrgs(() => results[calls++]);
    const fixture = await createFixture();

    const retry = picker(fixture).querySelector<HTMLButtonElement>('[data-testid="org-retry"]');
    expect(retry).toBeTruthy();
    retry!.click();
    await fixture.whenStable();

    expect(calls).toBe(2);
    expect(picker(fixture).querySelector('[role="alert"]')).toBeNull();
    const names = Array.from(picker(fixture).querySelectorAll('.role-assignment__org-btn')).map(b => b.textContent?.trim());
    expect(names).toEqual(['Org One']);
  });

  it('says there are no orgs to manage when the list is empty and nothing is searched', async () => {
    await setupFetchOrgs(() => of([]));
    const fixture = await createFixture();

    expect(picker(fixture).textContent).toContain('You have no organizations where you can manage roles.');
    expect(picker(fixture).textContent).not.toContain('No organizations match.');
  });

  it('says no orgs match when a search has no hits', async () => {
    await setup();
    const fixture = await createFixture();

    fixture.componentInstance.orgSearchText.set('zzz');
    await fixture.whenStable();

    expect(picker(fixture).textContent).toContain('No organizations match.');
    expect(picker(fixture).textContent).not.toContain('You have no organizations');
  });

  it('shows an error and clears the space spinner when the space fetch fails', async () => {
    await setupFetchOrgs(() => of([o1]), serverError);
    const fixture = await createFixture();

    fixture.componentInstance.pickOrg(o1);
    await fixture.whenStable();

    expect(fixture.componentInstance.spacesLoadingFor('o1')).toBe(false);
    const section = orgSection(fixture, 'o1');
    expect(section.textContent).not.toContain('Loading spaces');
    expect(section.textContent).not.toContain('No spaces in this organization.');
    expect(section.querySelector('[role="alert"]')?.textContent).toContain('Could not load spaces.');
  });

  it('space retry fetches the spaces again after a failure', async () => {
    const results = [serverError(), of([space1])];
    let calls = 0;
    await setupFetchOrgs(() => of([o1]), () => results[calls++]);
    const fixture = await createFixture();
    fixture.componentInstance.pickOrg(o1);
    await fixture.whenStable();

    const retry = orgSection(fixture, 'o1').querySelector<HTMLButtonElement>('[data-testid="space-retry"]');
    expect(retry).toBeTruthy();
    retry!.click();
    await fixture.whenStable();

    expect(calls).toBe(2);
    expect(orgSection(fixture, 'o1').querySelector('[role="alert"]')).toBeNull();
    expect(fixture.componentInstance.spacesFor('o1')).toEqual([space1]);
    expect(orgSection(fixture, 'o1').querySelector('[data-space="s1"]')).toBeTruthy();
  });

  it('E: orgsLoading is false after ngOnInit resolves', async () => {
    await setup();
    const fixture = await createFixture();

    const component = fixture.componentInstance;
    // After the synchronous of() from the harness resolves orgsLoading must be false
    expect(component.orgsLoading()).toBe(false);
  });
});
