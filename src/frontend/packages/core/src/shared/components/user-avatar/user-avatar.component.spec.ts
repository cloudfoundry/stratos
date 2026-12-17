import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { UserProfileInfo } from '@stratosui/store';
import { avatarInitials, UserAvatarComponent } from './user-avatar.component';

describe('avatarInitials', () => {
  it.each([
    { name: undefined, expected: null },
    { name: {}, expected: null },
    { name: { givenName: '  ', familyName: ' ' }, expected: null },
    { name: { givenName: ' ', familyName: 'Lovelace' }, expected: 'L' },
    { name: { givenName: ' Ada', familyName: 'Lovelace' }, expected: 'AL' },
  ])('gives $expected for $name', ({ name, expected }) => {
    expect(avatarInitials({ name } as UserProfileInfo, false)).toBe(expected);
  });
});

describe('UserAvatarComponent', () => {
  let component: UserAvatarComponent;
  let fixture: ComponentFixture<UserAvatarComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [
        UserAvatarComponent,
      ]
    });
    TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(UserAvatarComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // The initials are a picture of the user, not a label: the user menu
  // button is named "User menu" and the full name is shown beside every
  // avatar. Read out, they made the button's name differ from its
  // visible text (WCAG 2.5.3).
  it('hides the initials from assistive technology', async () => {
    fixture.componentRef.setInput('user', { name: { givenName: 'Ada', familyName: 'Lovelace' } } as any);
    await fixture.whenStable();
    const initials = [...fixture.nativeElement.querySelectorAll('div')].find((d: HTMLElement) => d.textContent?.trim() === 'AL' && !d.querySelector('div'));
    expect(initials).toBeTruthy();
    expect(initials.getAttribute('aria-hidden')).toBe('true');
  });
});
