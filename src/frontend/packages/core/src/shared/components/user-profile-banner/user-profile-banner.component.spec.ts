import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { UserProfileInfo } from '@stratosui/store';
import { UserProfileBannerComponent } from './user-profile-banner.component';
import { CoreModule } from '../../../core/core.module';

describe('UserProfileBannerComponent', () => {
  let component: UserProfileBannerComponent;
  let fixture: ComponentFixture<UserProfileBannerComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [
        UserProfileBannerComponent,
        CoreModule,
      ]
    });
    TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(UserProfileBannerComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // UAA gives a user made without a given or family name an empty name.
  it.each([
    { title: 'an empty name', profile: { name: {} }, lines: ['ada'] },
    { title: 'no name', profile: {}, lines: ['ada'] },
    { title: 'an empty name and an email', profile: { name: {}, emails: [{ value: 'ada@test.com' }] }, lines: ['ada', 'ada@test.com'] },
    { title: 'only a given name', profile: { name: { givenName: 'Ada' } }, lines: ['Ada'] },
    { title: 'only a family name', profile: { name: { familyName: 'Lovelace' } }, lines: ['Lovelace'] },
    { title: 'both names and an email', profile: { name: { givenName: 'Ada', familyName: 'Lovelace' }, emails: [{ value: 'ada@test.com' }] }, lines: ['Ada Lovelace', 'ada@test.com'] },
  ])('shows $lines for a user with $title', async ({ profile, lines }) => {
    fixture.componentRef.setInput('user', { userName: 'ada', ...profile } as UserProfileInfo);
    await fixture.whenStable();
    const shown = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.flex-1 > div')].map(line => line.textContent?.trim());
    expect(shown.filter(Boolean)).toEqual(lines);
  });
});
