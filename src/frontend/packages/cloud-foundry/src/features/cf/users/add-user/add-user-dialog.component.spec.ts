import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Signal, WritableSignal, provideZonelessChangeDetection, signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { of } from 'rxjs';
import { EndpointsDataService } from '@stratosui/store';

import { MAT_DIALOG_DATA, TailwindDialogRef, TailwindSnackBarService } from '@stratosui/core';

import { CfIdentityProvidersService } from '../../../../shared/data-services/cf-identity-providers.service';
import { CfUsersRolesDataService } from '../../../../services/domain-data/cf-users-roles-data.service';
import { UserInviteService } from '../../user-invites/user-invite.service';
import { CfUsersPagedDataService } from '../../../../shared/data-services/cf-users-paged-data.service';
import { CfRoleChange } from '../../../../store/types/users-roles.types';
import { OrgUserRoleNames } from '../../../../store/types/cf-user.types';
import { CfCurrentUserPermissions } from '../../../../user-permissions/cf-user-permissions-checkers';
import {
  provideRoleAssignmentTestDeps,
  RoleAssignmentDriver,
} from '../../../../shared/components/role-assignment/role-assignment.test-deps';
import * as addModule from '../../../../shared/signal-list-configs/user/cf-users-add';
import { StUser } from '../../../../services/endpoint-data/stratos-types';
import { AddUserDialogComponent, AddUserDialogData } from './add-user-dialog.component';

const CF_GUID = 'test-cf-guid';

// Harness cfg: one org (org-1 / Org One) with no spaces, all permissions granted.
const TEST_HARNESS_CFG = {
  orgs: [{ guid: 'org-1', name: 'Org One' }],
  spacesByOrg: { 'org-1': [] },
};

// The protected members these tests drive and read. They are protected
// because only the template uses them; the tests reach them through this
// view of the component instance.
interface AddUserDialogTestView {
  data: AddUserDialogData;
  pendingUsers: StUser[];
  origin: WritableSignal<string>;
  switchMode(mode: 'associate' | 'invite'): void;
  originOptions: Signal<string[]>;
  identities: WritableSignal<string[]>;
  identitiesValid: WritableSignal<boolean>;
  roleChanges: Signal<CfRoleChange[]>;
  submitting: Signal<boolean>;
  inviteTabVisible: Signal<boolean>;
  orgLocked: Signal<boolean>;
  rolesRequired: Signal<boolean>;
  canSubmit: Signal<boolean>;
  onRoleChangeSet(changes: CfRoleChange[]): void;
  submit(): Promise<void>;
}

interface MakeOpts {
  idpsOrigins?: string[];
  /** Whether the console user is a CF admin on the endpoint (default true). */
  admin?: boolean;
  /** Permission predicate for CurrentUserPermissionsService.can() (default: all granted). */
  permissions?: (perm: unknown, cf: string, org?: string, space?: string) => boolean;
}

function make(data: AddUserDialogData, opts: MakeOpts = {}): {
  cmp: AddUserDialogTestView;
  fixture: ComponentFixture<AddUserDialogComponent>;
  close: ReturnType<typeof vi.fn>;
  listOrigins: ReturnType<typeof vi.fn>;
} {
  const close = vi.fn();
  const listOrigins = vi.fn().mockReturnValue(of(opts.idpsOrigins ?? []));

  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: TailwindDialogRef, useValue: { close } },
      { provide: CfIdentityProvidersService, useValue: { listOrigins } },
      { provide: CfUsersRolesDataService, useValue: {} },
      { provide: UserInviteService, useValue: {} },
      { provide: TailwindSnackBarService, useValue: { open: vi.fn(), error: vi.fn() } },
      { provide: CfUsersPagedDataService, useValue: {} },
      { provide: EndpointsDataService, useValue: { endpointById: () => signal({ user: { admin: opts.admin ?? true } }) } },
      // Real RoleAssignmentComponent services (no stub, no overrideComponent).
      ...provideRoleAssignmentTestDeps({ ...TEST_HARNESS_CFG, permissions: opts.permissions }),
    ],
  });

  const fixture = TestBed.createComponent(AddUserDialogComponent);
  fixture.detectChanges();
  return { cmp: fixture.componentInstance as unknown as AddUserDialogTestView, fixture, close, listOrigins };
}

describe('AddUserDialogComponent', () => {
  beforeEach(() => TestBed.resetTestingModule());

  afterEach(() => {
    const httpMock = TestBed.inject(HttpTestingController);
    httpMock.match(() => true).forEach(req => req.flush({}));
    httpMock.verify();
  });

  it('defaults origin to "uaa"', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: false });
    expect(cmp.origin()).toBe('uaa');
  });

  it('keeps Add User focusable while it waits, and submits once', async () => {
    let answer!: (r: { ok: boolean; total: number; failed: number }) => void;
    const spy = vi.spyOn(addModule, 'addUsers').mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const { cmp, fixture } = make({ cfGuid: CF_GUID, orgGuid: 'org-1', orgName: 'Org One', userInviteAllowed: false });
    cmp.identities.set(['alice']);
    cmp.identitiesValid.set(true);
    await fixture.whenStable();
    expect(cmp.canSubmit()).toBe(true);
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-test="add-user-submit"]')!;
    button.click();
    await fixture.whenStable();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();
    expect(spy).toHaveBeenCalledTimes(1);
    answer({ ok: false, total: 1, failed: 1 });
    await fixture.whenStable();
    expect(button.getAttribute('aria-disabled')).toBeNull();
    spy.mockRestore();
  });

  it('hides the Invite tab when userInviteAllowed is false', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: false });
    expect(cmp.inviteTabVisible()).toBe(false);
  });

  it('shows the Invite tab when userInviteAllowed is true', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: true });
    expect(cmp.inviteTabVisible()).toBe(true);
  });

  describe('invite rights (admin or org manager)', () => {
    // Only an admin or the org's manager may invite (userinvite/invite.go
    // checkPermissions); ORGANIZATION_CHANGE_ROLES is that check.
    const managesOnly = (orgs: string[]) => (perm: unknown, _cf: string, org?: string) =>
      perm !== CfCurrentUserPermissions.ORGANIZATION_CHANGE_ROLES || (org ? orgs.includes(org) : orgs.length > 0);
    const orgChange = (orgGuid: string): CfRoleChange =>
      ({ userGuid: '', orgGuid, orgName: orgGuid, add: true, role: OrgUserRoleNames.USER });

    it('hides Invite on an org page from a user who does not manage that org', () => {
      const { cmp } = make(
        { cfGuid: CF_GUID, orgGuid: 'org-1', orgName: 'Org One', userInviteAllowed: true },
        { admin: false, permissions: managesOnly(['org-2']) },
      );
      expect(cmp.inviteTabVisible()).toBe(false);
    });

    it('hides Invite at CF level from a user who manages no org', () => {
      const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: true }, { admin: false, permissions: managesOnly([]) });
      expect(cmp.inviteTabVisible()).toBe(false);
    });

    it('at CF level, invites into the org picked in the dialog', async () => {
      const spy = vi.spyOn(addModule, 'addUsers').mockResolvedValue({ ok: true, total: 1, failed: 0 });
      const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: true });
      cmp.switchMode('invite');
      cmp.identities.set(['alice@example.com']);
      cmp.identitiesValid.set(true);
      cmp.onRoleChangeSet([orgChange('org-1')]);

      await cmp.submit();

      const [, req] = spy.mock.calls[0];
      expect(req.mode).toBe('invite');
      expect(req.orgGuid).toBe('org-1');
      expect(req.orgName).toBe('org-1');
      spy.mockRestore();
    });

    it('at CF level, needs a picked org the user manages before an invite can submit', () => {
      const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: true }, { admin: false, permissions: managesOnly(['org-1']) });
      cmp.switchMode('invite');
      cmp.identities.set(['alice@example.com']);
      cmp.identitiesValid.set(true);
      expect(cmp.canSubmit()).toBe(false);

      cmp.onRoleChangeSet([orgChange('org-2')]);
      expect(cmp.canSubmit()).toBe(false);

      cmp.onRoleChangeSet([orgChange('org-1')]);
      expect(cmp.canSubmit()).toBe(true);
    });
  });

  it('canSubmit is false when there are no valid identities', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: false });
    expect(cmp.canSubmit()).toBe(false);
  });

  it('needs a role before a non-admin can submit', () => {
    const { cmp } = make(
      { cfGuid: CF_GUID, orgGuid: 'org-1', orgName: 'Org One', userInviteAllowed: false },
      { admin: false },
    );
    const c = cmp;
    c.identities.set(['alice']);
    c.identitiesValid.set(true);
    expect(c.rolesRequired()).toBe(true);
    expect(c.canSubmit()).toBe(false);

    c.onRoleChangeSet([{ userGuid: '', orgGuid: 'org-1', orgName: 'Org One', add: true, role: OrgUserRoleNames.MANAGER }]);
    expect(c.canSubmit()).toBe(true);
  });

  it('lets a CF admin submit without a role', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: false }, { admin: true });
    const c = cmp;
    c.identities.set(['alice']);
    c.identitiesValid.set(true);
    expect(c.rolesRequired()).toBe(false);
    expect(c.canSubmit()).toBe(true);
  });

  it('locks org when opened with an orgGuid', () => {
    const { cmp } = make({ cfGuid: CF_GUID, orgGuid: 'org-1', userInviteAllowed: false });
    expect(cmp.orgLocked()).toBe(true);
  });

  it('populates originOptions from listOrigins and degrades gracefully on empty', () => {
    const { cmp: cmpWithOptions, listOrigins: spy1 } = make(
      { cfGuid: CF_GUID, userInviteAllowed: false },
      { idpsOrigins: ['uaa', 'ldap'] }
    );
    expect(spy1).toHaveBeenCalledWith(CF_GUID);
    expect(cmpWithOptions.originOptions()).toEqual(['uaa', 'ldap']);

    const { cmp: cmpEmpty } = make(
      { cfGuid: CF_GUID, userInviteAllowed: false },
      {}
    );
    expect(cmpEmpty.originOptions()).toEqual([]);
  });

  // ── Identity Provider Origin field (same field style as the others) ───────

  describe('origin field', () => {
    const DATA: AddUserDialogData = { cfGuid: CF_GUID, userInviteAllowed: true };

    it('free text: names the input, floats the label over the prefilled value, and updates origin', async () => {
      const { cmp, fixture } = make(DATA);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;

      const input = el.querySelector('input#origin-input') as HTMLInputElement;
      expect(input).toBeTruthy();
      expect(input.getAttribute('aria-label')).toBe('Identity Provider Origin');
      expect(input.value).toBe('uaa');

      // The floating label sits above the value instead of over it.
      const label = input.closest('app-form-field')!.querySelector('label') as HTMLLabelElement;
      expect(label.textContent).toContain('Identity Provider Origin');
      expect(label.className).toContain('-translate-y-');

      // No boxed input any more.
      expect(input.className).not.toContain('border');

      input.value = 'ldap';
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      expect(cmp.origin()).toBe('ldap');
    });

    it('options: renders a select named "Identity Provider Origin" and picking one updates origin', async () => {
      const { cmp, fixture } = make(DATA, { idpsOrigins: ['uaa', 'ldap'] });
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;

      expect(el.querySelector('input#origin-input')).toBeNull();
      const select = el.querySelector('app-select#origin-input') as HTMLElement;
      expect(select).toBeTruthy();
      const trigger = select.querySelector('[role="combobox"]') as HTMLElement;
      expect(trigger.getAttribute('aria-label')).toBe('Identity Provider Origin');
      // ngModel hands the value to the select in a microtask; the select
      // then renders it in a second pass.
      await fixture.whenStable();
      expect(trigger.textContent).toContain('uaa');

      // The options render when the list opens.
      trigger.click();
      await fixture.whenStable();
      const options = Array.from(select.querySelectorAll('.custom-option-content')) as HTMLElement[];
      expect(options.map(o => o.textContent?.trim())).toEqual(['uaa', 'ldap']);
      options[1].click();
      await fixture.whenStable();
      expect(cmp.origin()).toBe('ldap');
    });

    it('submit sends the origin chosen in the select', async () => {
      const spy = vi.spyOn(addModule, 'addUsers').mockResolvedValue({ ok: true, total: 1, failed: 0 });
      const { cmp, fixture } = make(DATA, { idpsOrigins: ['uaa', 'ldap'] });
      await fixture.whenStable();
      // The options render when the list opens.
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('app-select#origin-input [role="combobox"]')!.click();
      await fixture.whenStable();
      const options = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('app-select#origin-input .custom-option-content'),
      ) as HTMLElement[];
      options[1].click();
      await fixture.whenStable();
      cmp.identities.set(['alice']);
      cmp.identitiesValid.set(true);
      await cmp.submit();
      expect(spy.mock.calls[0][1].origin).toBe('ldap');
      spy.mockRestore();
    });

    it('submit sends the origin typed in the free-text field', async () => {
      const spy = vi.spyOn(addModule, 'addUsers').mockResolvedValue({ ok: true, total: 1, failed: 0 });
      const { cmp, fixture } = make(DATA);
      await fixture.whenStable();
      const input = (fixture.nativeElement as HTMLElement).querySelector('input#origin-input') as HTMLInputElement;
      input.value = 'okta';
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      cmp.identities.set(['alice']);
      cmp.identitiesValid.set(true);
      await cmp.submit();
      expect(spy.mock.calls[0][1].origin).toBe('okta');
      spy.mockRestore();
    });

    it('shows the origin field in associate mode only', async () => {
      const { cmp, fixture } = make(DATA);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('#origin-input')).toBeTruthy();

      cmp.switchMode('invite');
      await fixture.whenStable();
      expect(el.querySelector('#origin-input')).toBeNull();

      cmp.switchMode('associate');
      await fixture.whenStable();
      expect(el.querySelector('#origin-input')).toBeTruthy();
    });
  });

  // ── Widget integration tests ───────────────────────────────────────────────

  it('renders the shared role widget with an empty baseline (orgLocked false at CF level)', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: false });
    // No orgGuid → orgLocked is false
    expect(cmp.orgLocked()).toBe(false);
    // roleChanges starts empty
    expect(cmp.roleChanges()).toEqual([]);
  });

  // ── sentinel-user regression guard ────────────────────────────────────────
  // Ensures the [users] binding to RoleAssignmentComponent is never [] so
  // diffToChanges inner loops run and the widget can emit role changes.

  it('pendingUsers is a stable array with exactly one sentinel entry', () => {
    const { cmp } = make({ cfGuid: CF_GUID, userInviteAllowed: false });
    const pending = cmp.pendingUsers;
    expect(pending).toHaveLength(1);
    expect(pending[0].guid).toBeTruthy();
    expect(pending[0].guid).toBe('pending-add-user');
    expect(pending[0].cnsiGuid).toBe(CF_GUID);
  });

  it('locks the org in the widget when opened from an org page', () => {
    const { cmp } = make({
      cfGuid: CF_GUID,
      orgGuid: 'org-1',
      orgName: 'Org One',
      userInviteAllowed: false,
    });
    expect(cmp.orgLocked()).toBe(true);
    // The lockedOrg binding in the template resolves to { guid, name }
    // We verify the data fields that feed the binding:
    expect(cmp.data.orgGuid).toBe('org-1');
    expect(cmp.data.orgName).toBe('Org One');
  });

  it('onRoleChangeSet captures widget changeSet into roleChanges signal', () => {
    const { cmp } = make({ cfGuid: CF_GUID, orgGuid: 'org-1', orgName: 'Org One', userInviteAllowed: false });
    const change: CfRoleChange = {
      userGuid: '',
      orgGuid: 'org-1',
      orgName: 'Org One',
      add: true,
      role: OrgUserRoleNames.MANAGER,
    };
    cmp.onRoleChangeSet([change]);
    expect(cmp.roleChanges()).toEqual([change]);
  });

  it('submit forwards the widget grants to addUsers via req.changes', async () => {
    const spy = vi.spyOn(addModule, 'addUsers').mockResolvedValue({ ok: true, total: 1, failed: 0 });
    const { cmp, close } = make(
      { cfGuid: CF_GUID, orgGuid: 'org-1', orgName: 'Org One', userInviteAllowed: false },
    );
    const c = cmp;

    // Simulate widget emitting a role change
    const change: CfRoleChange = {
      userGuid: '',
      orgGuid: 'org-1',
      orgName: 'Org One',
      add: true,
      role: OrgUserRoleNames.MANAGER,
    };
    c.onRoleChangeSet([change]);

    // Provide a valid identity so canSubmit() is true.
    c.identities.set(['alice']);
    c.identitiesValid.set(true);

    await c.submit();

    expect(spy).toHaveBeenCalledOnce();
    const [, req] = spy.mock.calls[0];
    expect(req.mode).toBe('associate');
    expect(req.identities).toEqual(['alice']);
    expect(req.orgGuid).toBe('org-1');
    expect(req.orgName).toBe('Org One');
    // changes (not selection) carries the widget output
    expect(req.changes).toEqual([change]);
    expect(req.selection).toEqual({ orgRoles: [], spaceRolesBySpace: {} });

    // Full success → closed with true
    expect(close).toHaveBeenCalledWith(true);
    spy.mockRestore();
  });

  it('submit stays open (submitting false, not closed) on partial failure', async () => {
    const spy = vi.spyOn(addModule, 'addUsers').mockResolvedValue({ ok: false, total: 2, failed: 1 });
    const { cmp, close } = make(
      { cfGuid: CF_GUID, orgGuid: 'org-1', orgName: 'Org One', userInviteAllowed: false },
    );
    const c = cmp;

    c.identities.set(['alice', 'bob']);
    c.identitiesValid.set(true);

    await c.submit();

    expect(spy).toHaveBeenCalledOnce();
    // Partial failure → dialog stays open and submit re-enables.
    expect(close).not.toHaveBeenCalled();
    expect(c.submitting()).toBe(false);
    spy.mockRestore();
  });

  // ── EMPTY-GRANTS REGRESSION TEST ──────────────────────────────────────────
  // This is the regression net for the Phase 4 Critical: "Add User granting no
  // roles because diffToChanges iterated over an empty users array."
  //
  // Path: pick org → click Manager checkbox via the real widget DOM → submit
  //   → addUsers called with req.changes containing the toggled role.
  //
  // The real RoleAssignmentComponent is rendered (no stub). The driver drives
  // its DOM to produce a real changeSet emission. Confirms that the sentinel
  // [users] binding is non-empty (so diffToChanges runs) and the change flows
  // all the way to addUsers.

  it('grants the selected roles when adding a user (no empty change set)', async () => {
    const spy = vi.spyOn(addModule, 'addUsers').mockResolvedValue({ ok: true, total: 1, failed: 0 });

    // Open with a locked org so the org section is auto-shown (picker hidden).
    const { cmp, fixture } = make({
      cfGuid: CF_GUID,
      orgGuid: 'org-1',
      orgName: 'Org One',
      userInviteAllowed: false,
    });
    const c = cmp;

    // Wait for async init (fetchOrgs subscription + permission resolution).
    await fixture.whenStable();
    fixture.detectChanges();

    // The real widget is now rendered.  Drive it: toggle the Manager org role.
    const driver = new RoleAssignmentDriver(fixture);
    driver.toggleOrgRole('org-1', 'Manager');
    await fixture.whenStable();
    fixture.detectChanges();

    // The widget should have emitted a changeSet with one role grant.
    const roleChanges: CfRoleChange[] = c.roleChanges();
    expect(roleChanges.length).toBeGreaterThan(0);
    expect(roleChanges.some(r => r.role === OrgUserRoleNames.MANAGER && r.add === true)).toBe(true);

    // Provide a valid identity and submit.
    c.identities.set(['alice']);
    c.identitiesValid.set(true);
    await c.submit();

    expect(spy).toHaveBeenCalledOnce();
    const [, req] = spy.mock.calls[0];
    // req.changes must NOT be empty — this is the regression guard.
    const changes = req.changes ?? [];
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.some((r: CfRoleChange) => r.role === OrgUserRoleNames.MANAGER && r.add === true)).toBe(true);

    spy.mockRestore();
  });
});
