import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { ActivatedRouteSnapshot, provideRouter, RouteReuseStrategy, withRouterConfig } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

// The strategy imports DashboardBaseComponent purely for identity
// comparison. Stub it so the spec doesn't pull the whole app template
// tree — we only need a stable class reference.
vi.mock('./features/dashboard/dashboard-base/dashboard-base.component', () => ({
  DashboardBaseComponent: class DashboardBaseComponent {},
}));

import { CustomReuseStrategy } from './route-reuse-stragegy';

// Stand-in for a detail shell keyed by route params (like ApplicationBaseComponent).
class FakeShell {}

// Each snapshot stands for its own URL unless one is given: the cases
// below are moves between pages (tabs, resources), not a link to the page
// already shown.
let nextUrl = 0;
function snap(opts: {
  component?: unknown; data?: Record<string, unknown>; params?: Record<string, string>; root?: boolean; url?: string;
}): ActivatedRouteSnapshot {
  const path = opts.url ?? `page-${nextUrl++}`;
  const root = { outlet: 'primary', url: [{ toString: () => path }], children: [], queryParams: {}, fragment: null };
  return {
    component: opts.component ?? null,
    data: opts.data ?? {},
    params: opts.params ?? {},
    // Angular gives every node a route config except the root.
    routeConfig: opts.root ? null : {},
    root,
  } as unknown as ActivatedRouteSnapshot;
}

describe('CustomReuseStrategy', () => {
  const strat = new CustomReuseStrategy();

  it('reuses a component-keyed shell across tab switches (params unchanged)', () => {
    const curr = snap({ component: FakeShell, data: { reuseRoute: FakeShell }, params: { endpointId: 'cf1', id: 'app1' } });
    const future = snap({ component: FakeShell, data: { reuseRoute: FakeShell }, params: { endpointId: 'cf1', id: 'app1' } });
    expect(strat.shouldReuseRoute(future, curr)).toBe(true);
  });

  it('does NOT reuse a component-keyed shell across different resources (params differ) — #5519', () => {
    const curr = snap({ component: FakeShell, data: { reuseRoute: FakeShell }, params: { endpointId: 'cf1', id: 'app1' } });
    const future = snap({ component: FakeShell, data: { reuseRoute: FakeShell }, params: { endpointId: 'cf1', id: 'app2' } });
    expect(strat.shouldReuseRoute(future, curr)).toBe(false);
  });

  it('does not reuse a component route with no reuseRoute marker', () => {
    const curr = snap({ component: FakeShell, data: {}, params: { id: 'app1' } });
    const future = snap({ component: FakeShell, data: {}, params: { id: 'app1' } });
    expect(strat.shouldReuseRoute(future, curr)).toBe(false);
  });

  it('still reuses a data-only (component-less) reuseRoute:true route', () => {
    const curr = snap({ component: null, data: { reuseRoute: true }, params: {} });
    const future = snap({ component: null, data: { reuseRoute: true }, params: {} });
    expect(strat.shouldReuseRoute(future, curr)).toBe(true);
  });

  // The root snapshot node (and componentless path-group nodes) have
  // component: null and no reuseRoute marker. Returning false there makes
  // Angular recreate the whole ActivatedRoute tree, so every outlet below
  // rebuilds and the reuseRoute markers never get a say — which is exactly
  // how the #5519 fix stayed broken in the running app.
  it('reuses a componentless, unmarked node (root / path group) when params match', () => {
    const curr = snap({ component: null, data: {}, params: {} });
    const future = snap({ component: null, data: {}, params: {} });
    expect(strat.shouldReuseRoute(future, curr)).toBe(true);
  });

  // The router's first state after a page load has a root with no
  // component; the next navigation's root carries AppComponent. Not reusing
  // the root there rebuilt the whole tree, dashboard shell included, on the
  // first in-app navigation after every load.
  it('reuses the root even when only one side carries AppComponent', () => {
    class AppComponent {}
    const curr = snap({ root: true, component: null });
    const future = snap({ root: true, component: AppComponent });
    expect(strat.shouldReuseRoute(future, curr)).toBe(true);
  });

  it('does NOT reuse a componentless, unmarked node when params differ', () => {
    const curr = snap({ component: null, data: {}, params: { endpointId: 'cf1' } });
    const future = snap({ component: null, data: {}, params: { endpointId: 'cf2' } });
    expect(strat.shouldReuseRoute(future, curr)).toBe(false);
  });

  it('reuses an unmarked component route when the URL is the one already shown', () => {
    const curr = snap({ component: FakeShell, data: {}, params: { id: 'app1' }, url: 'summary' });
    const future = snap({ component: FakeShell, data: {}, params: { id: 'app1' }, url: 'summary' });
    expect(strat.shouldReuseRoute(future, curr)).toBe(true);
  });
});

// A link to the page already shown (a self-link) runs a navigation, as the
// app sets onSameUrlNavigation: 'reload'. Rebuilding the page then took the
// focused link out of it, and focus fell to the page body (WCAG 2.4.3).
describe('CustomReuseStrategy with the router', () => {
  @Component({ template: 'page' })
  class PageComponent {}

  async function harness() {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([{ path: 'a', component: PageComponent }], withRouterConfig({ onSameUrlNavigation: 'reload' })),
        { provide: RouteReuseStrategy, useClass: CustomReuseStrategy },
      ],
    });
    return RouterTestingHarness.create();
  }

  it('keeps the page for a link to the URL already shown', async () => {
    const h = await harness();
    const first = await h.navigateByUrl('/a', PageComponent);
    const again = await h.navigateByUrl('/a', PageComponent);
    expect(again).toBe(first);
  });

  it('still builds the page again when the URL changes', async () => {
    const h = await harness();
    const first = await h.navigateByUrl('/a', PageComponent);
    const other = await h.navigateByUrl('/a?tab=2', PageComponent);
    expect(other).not.toBe(first);
  });
});

// A page that keeps itself while its query changes, next to a page that
// sits one level deeper, below a path group. The two meet at the level where
// one has a component and the other has none.
describe('CustomReuseStrategy between a kept page and a path group', () => {
  @Component({ template: 'kept' })
  class KeptComponent {}
  @Component({ template: 'other' })
  class OtherComponent {}

  async function harness() {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'kept', children: [{ path: '', component: KeptComponent, data: { reuseRoute: KeptComponent } }] },
          { path: 'group', children: [{ path: '', children: [{ path: '', component: OtherComponent }] }] },
        ]),
        { provide: RouteReuseStrategy, useClass: CustomReuseStrategy },
      ],
    });
    return RouterTestingHarness.create();
  }

  it('leaves the kept page for a page below a path group', async () => {
    const h = await harness();
    await h.navigateByUrl('/kept');
    await h.navigateByUrl('/group');
    expect(h.routeNativeElement?.textContent).toBe('other');
  });

  it('shows the kept page after a page below a path group', async () => {
    const h = await harness();
    await h.navigateByUrl('/group');
    await h.navigateByUrl('/kept');
    expect(h.routeNativeElement?.textContent).toBe('kept');
  });

  it('keeps the page while only its query changes', async () => {
    const h = await harness();
    const first = await h.navigateByUrl('/kept', KeptComponent);
    const again = await h.navigateByUrl('/kept?view=cve', KeptComponent);
    expect(again).toBe(first);
  });
});
