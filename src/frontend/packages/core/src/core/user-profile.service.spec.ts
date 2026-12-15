import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApplicationRef, provideZonelessChangeDetection, signal, WritableSignal } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { SessionData, UserProfileInfo } from '@stratosui/store';
import { proxyAPIVersion } from '@stratosui/store';

import { AuthSignalService } from './signals/auth-signal.service';
import { userFullName, UserProfileService } from './user-profile.service';

const SESSION: SessionData = {
  valid: true,
  user: { guid: 'user-1', name: 'admin', admin: true, scopes: [] },
  sessionExpiresOn: Date.now() + 60 * 60 * 1000,
  plugins: { demo: false },
  config: {},
};

const PROFILE = { id: 'user-1', userName: 'admin', emails: [] } as unknown as UserProfileInfo;
const PROFILE_URL = `/pp/${proxyAPIVersion}/users/user-1`;

describe('userFullName', () => {
  it.each([
    { title: 'no profile', profile: null, expected: '' },
    { title: 'no name', profile: {}, expected: '' },
    { title: 'an empty name', profile: { name: {} }, expected: '' },
    { title: 'blank names', profile: { name: { givenName: '', familyName: ' ' } }, expected: '' },
    { title: 'only a given name', profile: { name: { givenName: 'Ada' } }, expected: 'Ada' },
    { title: 'only a family name', profile: { name: { familyName: 'Lovelace' } }, expected: 'Lovelace' },
    { title: 'both names', profile: { name: { givenName: 'Ada', familyName: 'Lovelace' } }, expected: 'Ada Lovelace' },
  ])('gives "$expected" for $title', ({ profile, expected }) => {
    expect(userFullName(profile as UserProfileInfo | null)).toBe(expected);
  });
});

describe('UserProfileService', () => {
  let sessionData: WritableSignal<SessionData | null>;
  let service: UserProfileService;
  let httpMock: HttpTestingController;

  function setUp(session: SessionData | null) {
    sessionData = signal<SessionData | null>(session);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthSignalService, useValue: { sessionData } },
        UserProfileService,
      ],
    });
    service = TestBed.inject(UserProfileService);
    httpMock = TestBed.inject(HttpTestingController);
  }

  // The resource sends its request on the next tick.
  const profileRequest = () => {
    TestBed.tick();
    return httpMock.expectOne(r => r.method === 'GET' && r.url === PROFILE_URL);
  };

  // The resource takes a response once the app settles.
  const settle = () => TestBed.inject(ApplicationRef).whenStable();

  afterEach(() => httpMock.verify());

  describe('with a session user', () => {
    beforeEach(() => setUp(SESSION));

    it('gives no profile until one is loaded, and loads it once', async () => {
      expect(service.userProfile()).toBeNull();
      TestBed.tick();
      httpMock.expectNone(PROFILE_URL);

      service.loadUserProfile();
      service.loadUserProfile();
      profileRequest().flush(PROFILE);
      await settle();
      TestBed.tick();
      httpMock.expectNone(PROFILE_URL);
      expect(service.userProfile()?.id).toBe('user-1');
    });

    it('fetchUserProfile reads the profile again (explicit refresh)', async () => {
      service.loadUserProfile();
      profileRequest().flush(PROFILE);
      await settle();

      service.fetchUserProfile();
      profileRequest().flush({ ...PROFILE, userName: 'renamed' });
      await settle();
      expect(service.userProfile()?.userName).toBe('renamed');
    });

    // The page that refreshes the profile shows it, so the profile has been
    // read before the failed read.
    it('keeps the last profile when a read fails, and says the read failed', async () => {
      service.loadUserProfile();
      profileRequest().flush(PROFILE);
      await settle();
      expect(service.userProfile()?.id).toBe('user-1');

      service.fetchUserProfile();
      profileRequest().flush('', { status: 500, statusText: 'Server Error' });
      await settle();
      expect(service.userProfile()?.id).toBe('user-1');
      expect(service.isError()).toBe(true);
    });

    it('keeps the last error answer while a fetch runs', async () => {
      service.loadUserProfile();
      profileRequest().flush('', { status: 500, statusText: 'Server Error' });
      await settle();
      expect(service.isError()).toBe(true);

      service.fetchUserProfile();
      const again = profileRequest();
      expect(service.isError()).toBe(true);

      again.flush(PROFILE);
      await settle();
      expect(service.isError()).toBe(false);
    });
  });

  // A page may ask before the session has its user; the fetch follows.
  it('fetches once the session has a user, when asked before', async () => {
    setUp(null);
    service.loadUserProfile();
    TestBed.tick();
    httpMock.expectNone(() => true);

    sessionData.set(SESSION);
    profileRequest().flush(PROFILE);
    await settle();
    expect(service.userProfile()?.id).toBe('user-1');
  });
});
