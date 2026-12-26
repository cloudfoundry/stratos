import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { RouterTestingModule } from '@angular/router/testing';
import { of } from 'rxjs';

import { STORE_TEST_PROVIDERS, createBasicStoreModule, AppTestModule } from '@test-framework/core-test.helper';
import { CoreTestingModule } from "@test-framework/core-test.modules";
import { CoreModule } from '../../../core/core.module';
import { CurrentUserPermissionsService } from '../../../core/permissions/current-user-permissions.service';
import { UserProfileService } from '../../../core/user-profile.service';
import { SharedModule } from '../../../shared/shared.module';
import { TabNavService } from '../../../tab-nav.service';
import { EditProfileInfoComponent } from './edit-profile-info.component';

describe('EditProfileInfoComponent', () => {
  let component: EditProfileInfoComponent;
  let fixture: ComponentFixture<EditProfileInfoComponent>;

  // Mock UserProfileService to avoid entity catalog issues
  const mockUserProfileService = {
    userProfile: signal({
      id: 'test-user',
      name: {
        familyName: 'User',
        givenName: 'Test'
      },
      userName: 'test-user',
      emails: [{
        primary: true,
        value: 'test@test.com'
      }],
      meta: {
        version: 1,
        created: '',
        lastModified: ''
      },
      verified: true,
      active: true,
      passwordLastModified: '',
      schemas: '',
      zoneId: '',
      origin: ''
    }),
    isError: signal(false),
    loadUserProfile: vi.fn(),
    fetchUserProfile: vi.fn(),
    getPrimaryEmailAddress: vi.fn().mockReturnValue('test@test.com'),
    setPrimaryEmailAddress: vi.fn(),
    updateProfile: vi.fn().mockReturnValue(of([{}, {}]))
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        CoreModule,
        SharedModule,
        RouterTestingModule,
        NoopAnimationsModule,
        CoreTestingModule,
        createBasicStoreModule(),
        AppTestModule,
        EditProfileInfoComponent,
      ],
      providers: [
        ...STORE_TEST_PROVIDERS,
        { provide: UserProfileService, useValue: mockUserProfileService },
        TabNavService,
        CurrentUserPermissionsService,
        provideZonelessChangeDetection(),
      ],
    });
    TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(EditProfileInfoComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('fills the form from the loaded profile', async () => {
    expect(mockUserProfileService.loadUserProfile).toHaveBeenCalled();
    expect(component.editProfileForm.value.givenName).toBe('Test');
    expect(component.editProfileForm.value.emailAddress).toBe('test@test.com');
  });

  // WCAG 1.3.5: fields about the user state their purpose to the browser.
  it('states the purpose of the name and email fields', () => {
    const purpose = (name: string) => (fixture.nativeElement as HTMLElement)
      .querySelector(`input[formcontrolname="${name}"]`)?.getAttribute('autocomplete');
    expect(purpose('givenName')).toBe('given-name');
    expect(purpose('familyName')).toBe('family-name');
    expect(purpose('emailAddress')).toBe('email');
  });

  it('fills the form of a user who has no name', async () => {
    const loaded = mockUserProfileService.userProfile();
    try {
      mockUserProfileService.userProfile.set({ ...loaded, name: undefined } as unknown as typeof loaded);
      const page = TestBed.createComponent(EditProfileInfoComponent);
      await page.whenStable();
      expect(page.componentInstance.editProfileForm.value.givenName).toBeFalsy();
      expect(page.componentInstance.editProfileForm.value.emailAddress).toBe('test@test.com');
    } finally {
      mockUserProfileService.userProfile.set(loaded);
    }
  });

  // The Change Password fields show only to a user with 'password.write'.
  it('offers Change Password only with the password permission', async () => {
    const canChange = signal(false);
    vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockReturnValue(canChange);
    const page = TestBed.createComponent(EditProfileInfoComponent);
    await page.whenStable();
    const text = () => (page.nativeElement as HTMLElement).textContent ?? '';
    expect(text()).not.toContain('Change Password');

    canChange.set(true);
    await page.whenStable();
    expect(text()).toContain('Change Password');
  });

  it('says the new passwords do not match', async () => {
    vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockReturnValue(signal(true));
    const page = TestBed.createComponent(EditProfileInfoComponent);
    await page.whenStable();
    const type = async (name: string, value: string) => {
      const input = (page.nativeElement as HTMLElement).querySelector<HTMLInputElement>(`input[formcontrolname="${name}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await page.whenStable();
      return input;
    };
    await type('newPassword', 'first');
    const confirm = await type('confirmPassword', 'second');
    const id = confirm.getAttribute('aria-errormessage');
    expect((page.nativeElement as HTMLElement).querySelector(`#${id}`)?.textContent?.trim())
      .toBe('This does not match the new password');

    // The new password can change after it was confirmed.
    await type('confirmPassword', 'first');
    expect(page.componentInstance.editProfileForm.controls.confirmPassword.valid).toBe(true);
    await type('newPassword', 'third');
    expect(page.componentInstance.editProfileForm.controls.confirmPassword.valid).toBe(false);
    await type('newPassword', 'first');
    expect(page.componentInstance.editProfileForm.controls.confirmPassword.valid).toBe(true);
  });
});
