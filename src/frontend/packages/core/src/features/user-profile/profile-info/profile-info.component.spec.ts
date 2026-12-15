import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { RouterTestingModule } from '@angular/router/testing';
import { By } from '@angular/platform-browser';
import { of } from 'rxjs';

import { STORE_TEST_PROVIDERS, createBasicStoreModule, AppTestModule, CoreTestingModule } from '@test-framework';
import { CoreModule } from '../../../core/core.module';
import { DashboardDataService } from '../../../core/dashboard-data.service';
import { UserProfileBannerComponent } from '../../../shared/components/user-profile-banner/user-profile-banner.component';
import { MetadataItemComponent } from '../../../shared/components/metadata-item/metadata-item.component';
import { CurrentUserPermissionsService } from '../../../core/permissions/current-user-permissions.service';
import { UserProfileService } from '../../../core/user-profile.service';
import { SharedModule } from '../../../shared/shared.module';
import { TabNavService } from '../../../tab-nav.service';
import { ProfileInfoComponent } from './profile-info.component';

describe('ProfileInfoComponent', () => {
  let component: ProfileInfoComponent;
  let fixture: ComponentFixture<ProfileInfoComponent>;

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
        ProfileInfoComponent,
      ],
      providers: [
        ...STORE_TEST_PROVIDERS,
        { provide: UserProfileService, useValue: mockUserProfileService },
        TabNavService,
        CurrentUserPermissionsService,
        provideZonelessChangeDetection(),
      ]
    });
    TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(ProfileInfoComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('puts its card titles one level below the page title', () => {
    const titles = [...fixture.nativeElement.querySelectorAll('h2.card-title')] as HTMLElement[];
    expect(titles.map(t => t.textContent)).toEqual(['Summary', 'Local Settings']);
  });

  // The page loads the profile itself; the header's user menu, which also
  // loads it, can be configured away.
  it('loads the profile it shows', () => {
    mockUserProfileService.loadUserProfile.mockClear();
    TestBed.createComponent(ProfileInfoComponent);
    expect(mockUserProfileService.loadUserProfile).toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('test@test.com');
  });

  // UAA gives a user made without a given or family name an empty name.
  it.each([
    { title: 'no name', name: undefined, shown: 'No Name' },
    { title: 'an empty name', name: {}, shown: 'No Name' },
    { title: 'only a given name', name: { givenName: 'Test' }, shown: 'Test' },
    { title: 'only a family name', name: { familyName: 'User' }, shown: 'User' },
    { title: 'both names', name: { givenName: 'Test', familyName: 'User' }, shown: 'Test User' },
  ])('shows "$shown" in the summary of a user with $title', async ({ name, shown }) => {
    const loaded = mockUserProfileService.userProfile();
    try {
      mockUserProfileService.userProfile.set({ ...loaded, name } as typeof loaded);
      await fixture.whenStable();
      const item = fixture.debugElement.queryAll(By.directive(MetadataItemComponent))
        .find(i => i.componentInstance.label() === 'Name')!;
      expect(item.nativeElement.textContent).toMatch(new RegExp(`Name\\s*${shown}\\s*$`));
    } finally {
      mockUserProfileService.userProfile.set(loaded);
    }
  });

  // Edit shows to a user with 'scim.write' once the profile loaded.
  it('offers Edit only with the profile permission', () => {
    const canEdit = signal(false);
    vi.spyOn(TestBed.inject(CurrentUserPermissionsService), 'can').mockReturnValue(canEdit);
    const page = TestBed.createComponent(ProfileInfoComponent).componentInstance;
    expect(page.canEdit()).toBe(false);
    canEdit.set(true);
    expect(page.canEdit()).toBe(true);
  });

  // The banner shows the user's Gravatar only while the dashboard allows it.
  it('hands the banner the gravatar setting as it changes', async () => {
    const banner = () => fixture.debugElement.query(By.directive(UserProfileBannerComponent)).componentInstance as UserProfileBannerComponent;
    TestBed.inject(DashboardDataService).setGravatarEnabled(false);
    await fixture.whenStable();
    expect(banner().allowGravatar()).toBe(false);

    TestBed.inject(DashboardDataService).setGravatarEnabled(true);
    await fixture.whenStable();
    expect(banner().allowGravatar()).toBe(true);
  });
});
