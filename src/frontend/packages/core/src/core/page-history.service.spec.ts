import { Component, provideZonelessChangeDetection } from '@angular/core';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { filter } from 'rxjs/operators';
import { beforeEach, describe, expect, it } from 'vitest';

import { PageHistoryService, isHeaderPage } from './page-history.service';

@Component({ template: '' })
class PageStubComponent { }

describe('PageHistoryService', () => {
  let history: PageHistoryService;
  let router: Router;
  let location: Location;

  const visit = async (url: string, replaceUrl = false) => {
    await router.navigateByUrl(url, { replaceUrl });
  };
  const back = async () => {
    const done = firstValueFrom(router.events.pipe(filter(e => e instanceof NavigationEnd)));
    location.back();
    await done;
  };

  beforeEach(async () => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideLocationMocks(),
        provideRouter([
          { path: 'home', title: 'Home', component: PageStubComponent },
          { path: 'apps', title: 'Applications', component: PageStubComponent },
          { path: 'apps/:id', title: 'my-app', component: PageStubComponent },
          { path: 'about', title: 'About', component: PageStubComponent },
          { path: 'about/diagnostics', title: 'Diagnostics', component: PageStubComponent },
          { path: 'events', title: 'Notifications', component: PageStubComponent },
        ]),
      ],
    });
    history = TestBed.inject(PageHistoryService);
    router = TestBed.inject(Router);
    location = TestBed.inject(Location);
    // A test router only hears the browser's Back once told to listen.
    router.setUpLocationChangeListener();
    await visit('/home');
  });

  it('has no earlier page on the first page of the tab', () => {
    expect(history.previous()).toBeNull();
  });

  it('names the page before this one, with its title', async () => {
    await visit('/apps');
    await visit('/apps/a1?tab=routes');
    expect(history.previous()).toEqual({ url: '/apps', title: 'Applications' });
  });

  it('follows the browser back to the earlier page', async () => {
    await visit('/apps');
    await visit('/apps/a1');
    await back();
    expect(location.path()).toBe('/apps');
    expect(history.previous()).toEqual({ url: '/home', title: 'Home' });
    await back();
    expect(history.previous()).toBeNull();
  });

  it('lets a replaced page take the place of the one it replaces', async () => {
    await visit('/apps/a1');
    await visit('/apps', true);
    expect(history.previous()).toEqual({ url: '/home', title: 'Home' });
  });

  // About, Profile, API Keys and Notifications work like a dialog over the
  // page the user was on; closing one returns there.
  it('keeps the last page outside the header pages to return to', async () => {
    await visit('/apps/a1');
    await visit('/about');
    await visit('/about/diagnostics');
    await visit('/events');
    expect(history.returnPage()).toEqual({ url: '/apps/a1', title: 'my-app' });
  });

  // Closing a header page works like closing a dialog: the tab goes back to
  // the page the user was on, and the header pages leave the history, so
  // Back from there opens the page before it.
  it('closes the header pages back to the page the user was on', async () => {
    await visit('/apps/a1');
    await visit('/about');
    await visit('/about/diagnostics');
    const done = firstValueFrom(router.events.pipe(filter(e => e instanceof NavigationEnd)));
    history.close();
    await done;
    expect(location.path()).toBe('/apps/a1');
    expect(history.previous()).toEqual({ url: '/home', title: 'Home' });
  });

  it('closes a header page to Home when the tab has no earlier page', async () => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideLocationMocks(), provideRouter([
        { path: 'home', title: 'Home', component: PageStubComponent },
        { path: 'about', title: 'About', component: PageStubComponent },
      ])],
    });
    const alone = TestBed.inject(PageHistoryService);
    await TestBed.inject(Router).navigateByUrl('/about');
    expect(alone.returnPage()).toBeNull();
    alone.close();
    await firstValueFrom(TestBed.inject(Router).events.pipe(filter(e => e instanceof NavigationEnd)));
    expect(TestBed.inject(Location).path()).toBe('/home');
    expect(alone.previous()).toBeNull();
  });

  // The pages of the tab outlive a reload: the new page history picks them
  // up and finds the page shown by the key its history entry carries.
  it('keeps the pages of the tab through a reload', async () => {
    await visit('/apps');
    await visit('/apps/a1');
    await visit('/about');
    const reloaded = TestBed.runInInjectionContext(() => new PageHistoryService());
    expect(reloaded.previous()).toEqual({ url: '/apps/a1', title: 'my-app' });
    expect(reloaded.returnPage()).toEqual({ url: '/apps/a1', title: 'my-app' });
    await back();
    expect(reloaded.previous()).toEqual({ url: '/apps', title: 'Applications' });
  });

  it('starts from the page already shown when it is created late', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideLocationMocks(), provideRouter([
        { path: 'home', title: 'Home', component: PageStubComponent },
        { path: 'apps', title: 'Applications', component: PageStubComponent },
      ])],
    });
    await TestBed.inject(Router).navigateByUrl('/home');
    const late = TestBed.inject(PageHistoryService);
    await TestBed.inject(Router).navigateByUrl('/apps');
    expect(late.previous()).toEqual({ url: '/home', title: 'Home' });
  });

  it('tells the header pages from the rest', () => {
    expect(['/about', '/about/diagnostics/counts', '/user-profile/edit', '/api-keys', '/events?x=1'].map(isHeaderPage))
      .toEqual([true, true, true, true, true]);
    expect(['/home', '/aboutx', '/applications'].map(isHeaderPage)).toEqual([false, false, false]);
  });
});
