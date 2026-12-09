import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideRouter, Routes } from '@angular/router';
import { describe, it, expect, beforeEach } from 'vitest';

import { appRoutes } from '../../app.routing';
import { ENDPOINTS_ROUTES } from '../../features/endpoints/endpoints.routes';
import { PageNotFoundComponentComponent } from './page-not-found-component.component';

// The titles of every catch-all route in `routes`, at any depth.
function notFoundTitles(routes: Routes): unknown[] {
  return routes.flatMap(r => [
    ...(r.path === '**' ? [r.title] : []),
    ...notFoundTitles(r.children ?? []),
  ]);
}

describe('PageNotFoundComponentComponent', () => {
  let component: PageNotFoundComponentComponent;
  let fixture: ComponentFixture<PageNotFoundComponentComponent>;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideRouter([])],
      imports: [PageNotFoundComponentComponent],
    });
    fixture = TestBed.createComponent(PageNotFoundComponentComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // A screen reader read the big "4 ? 4" as "4 4": the 0 is an icon.
  it('reads 404 as one image and the message as the page heading', () => {
    const root = fixture.nativeElement as HTMLElement;
    const code = root.querySelector('.page-not-found__404-outer')!;
    expect(code.getAttribute('role')).toBe('img');
    expect(code.getAttribute('aria-label')).toBe('404');
    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Page not found');
  });

  // Nothing is around this page: the section catch-all routes take themselves
  // out and navigate again, so every unknown address ends at the root.
  it('is the main landmark of the page', () => {
    expect((fixture.nativeElement as HTMLElement).querySelector('main h1')).not.toBeNull();
  });

  it('goes home by a link', () => {
    const home = (fixture.nativeElement as HTMLElement).querySelector('a[href="/"]');
    expect(home?.textContent?.trim()).toBe('Home');
  });

  it('titles the catch-all routes "Page not found"', () => {
    const titles = notFoundTitles([...appRoutes, ...ENDPOINTS_ROUTES]);
    expect(titles).toHaveLength(2);
    expect(titles).toEqual(['Page not found', 'Page not found']);
  });
});
