import { Component, inject, provideZonelessChangeDetection } from '@angular/core';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { filter } from 'rxjs/operators';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PageHistoryService, isHeaderPage } from './page-history.service';

@Component({ template: '' })
class PageStubComponent { }

describe('PageHistoryService', () => {
  // A guard that sends the router to the same page again, once: the route
  // guards of the Cloud Foundry pages do this after a reload.
  let redirecting = false;
  const redirectOnce = () => {
    if (!redirecting) {
      return true;
    }
    redirecting = false;
    return inject(Router).parseUrl('/apps');
  };
  // A guard that starts the same move again itself and stops this one, once:
  // the extension routes guard does this the first time a section loads.
  let renavigating = false;
  const renavigateOnce = (url: string) => {
    if (!renavigating) {
      return true;
    }
    renavigating = false;
    void inject(Router).navigateByUrl(url);
    return false;
  };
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
    redirecting = false;
    renavigating = false;
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideLocationMocks(),
        provideRouter([
          { path: 'home', title: 'Home', component: PageStubComponent },
          { path: 'apps', title: 'Applications', component: PageStubComponent, canActivate: [() => redirectOnce(), (_r, state) => renavigateOnce(state.url)] },
          { path: 'apps/:id', title: 'my-app', component: PageStubComponent },
          { path: 'about', title: 'About', component: PageStubComponent },
          { path: 'about/diagnostics', title: 'Diagnostics', component: PageStubComponent },
          { path: 'about/diagnostics/:part', title: 'Diagnostics part', component: PageStubComponent },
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

  // About, Diagnostics, Profile, API Keys and Notifications work like
  // dialogs, stacked over the page the user was on: one opened from another
  // closes back to the one under it.
  it('returns from a dialog to what is under it', async () => {
    await visit('/apps/a1');
    await visit('/about');
    expect(history.returnPage()).toEqual({ url: '/apps/a1', title: 'my-app' });
    await visit('/about/diagnostics');
    await visit('/about/diagnostics/counts');
    expect(history.returnPage()).toEqual({ url: '/about', title: 'About' });
    await visit('/events');
    expect(history.returnPage()).toEqual({ url: '/about/diagnostics/counts', title: 'Diagnostics part' });
  });

  // Closing a dialog goes back in the tab to what is under it, and the
  // dialog's pages leave the history, so Back from there opens the page
  // before it.
  it('closes one dialog at a time', async () => {
    await visit('/apps/a1');
    await visit('/about');
    await visit('/about/diagnostics');
    await visit('/about/diagnostics/counts');
    const closed = () => firstValueFrom(router.events.pipe(filter(e => e instanceof NavigationEnd)));
    let done = closed();
    history.close();
    await done;
    expect(location.path()).toBe('/about');
    expect(history.previous()).toEqual({ url: '/apps/a1', title: 'my-app' });
    done = closed();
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

  // After a reload the router rewrites the history state of the entry the
  // browser moves back to without the page key (seen on the lab: Close, then
  // Back, opened the header page again). The key the browser gave back with
  // the move is the one to go by.
  it('finds the page the browser moves back to when the router rewrites its state', async () => {
    await visit('/apps');
    await visit('/apps/a1');
    // The router's own write for the move back, without the key.
    const write = location.replaceState.bind(location);
    let first = true;
    vi.spyOn(location, 'replaceState').mockImplementation((path, query, state) => {
      const routerWrite = first;
      first = false;
      write(path, query, routerWrite ? { navigationId: 99 } : state);
    });
    await back();
    expect(location.path()).toBe('/apps');
    expect(history.previous()).toEqual({ url: '/home', title: 'Home' });
    expect(history.current()).toEqual({ url: '/apps', title: 'Applications' });
  });

  // The redirect is a new navigation that carries none of the history state
  // the browser gave back with the move.
  it('finds the page the browser moves back to when a guard redirects the move', async () => {
    await visit('/apps');
    await visit('/apps/a1');
    redirecting = true;
    const done = firstValueFrom(router.events.pipe(filter(e => e instanceof NavigationEnd)));
    location.back();
    await done;
    expect(location.path()).toBe('/apps');
    expect(history.previous()).toEqual({ url: '/home', title: 'Home' });
  });

  it('finds the page the browser moves back to when a guard starts the move again', async () => {
    await visit('/apps');
    await visit('/apps/a1');
    renavigating = true;
    const done = firstValueFrom(router.events.pipe(filter(e => e instanceof NavigationEnd)));
    location.back();
    await done;
    expect(location.path()).toBe('/apps');
    expect(history.previous()).toEqual({ url: '/home', title: 'Home' });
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
