import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { Router } from '@angular/router';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { RouterTestingModule } from '@angular/router/testing';
import { createBasicStoreModule } from '@stratosui/store/testing';

import { CoreTestingModule } from "@test-framework/core-test.modules";
import { CustomizationService, MDAppModule } from '@stratosui/core';
import { StratosBrandingService } from '../../../../../theme/stratos-branding.service';
import { SideNavComponent } from './side-nav.component';
import { AuthSignalService } from '../../../core/signals/auth-signal.service';
import { CurrentUserPermissionsService } from '../../../core/permissions/current-user-permissions.service';


@Component({ template: '', standalone: true })
class PageStubComponent {}

describe('SideNavComponent', () => {
  let component: SideNavComponent;
  let fixture: ComponentFixture<SideNavComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      
      imports: [
        RouterTestingModule,
        MDAppModule,
        CoreTestingModule,
        createBasicStoreModule(),
        SideNavComponent,
      ],
      providers: [
        
        CustomizationService,
        provideZonelessChangeDetection(),
      ]
    
    });
      TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(SideNavComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  // Pages also have a named page-tab nav; each landmark needs its own name.
  it('names its navigation landmark', () => {
    const nav = (fixture.nativeElement as HTMLElement).querySelector('nav')!;
    expect(nav.getAttribute('aria-label')).toBe('Main');
  });

  // An icon's ligature text ("home") is not part of a name.
  const nameText = (el: Element): string => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('[aria-hidden="true"], .hidden').forEach(e => e.remove());
    return copy.textContent!.replace(/\s+/g, ' ').trim();
  };

  it('names its items without their icon text', async () => {
    fixture.componentRef.setInput('tabs', [{ link: '/home', label: 'Home', matIcon: 'home' }]);
    fixture.componentRef.setInput('iconMode', false);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(nameText(el.querySelector('a.nav-item')!)).toBe('Home');
    expect(el.querySelector('.nav-toggle')!.getAttribute('aria-label')).toBe('Collapse sidebar');
    // The logo's name is the text beside it, said once.
    expect(el.querySelector('.nav-logo-img')!.getAttribute('alt')).toBe('');

    fixture.componentRef.setInput('iconMode', true);
    await fixture.whenStable();
    expect(el.querySelector('.nav-logo-img')!.getAttribute('alt')).not.toBe('');
  });

  it('shows icons only until told otherwise, and says when the mode changes', async () => {
    const changedMode = vi.fn();
    component.changedMode.subscribe(changedMode);
    const logoText = () => (fixture.nativeElement as HTMLElement).querySelector('.nav-logo-text')!;
    expect(logoText().classList.contains('hidden')).toBe(true);
    expect(changedMode).not.toHaveBeenCalled();

    fixture.componentRef.setInput('iconMode', false);
    await fixture.whenStable();
    expect(logoText().classList.contains('hidden')).toBe(false);
    expect(changedMode).toHaveBeenCalledTimes(1);

    fixture.componentRef.setInput('iconMode', true);
    await fixture.whenStable();
    expect(logoText().classList.contains('hidden')).toBe(true);
    expect(changedMode).toHaveBeenCalledTimes(2);
  });

  // HIDE_NAV_LOGOUT is delivered in the session config; the side nav reads it
  // to drop its own Sign Out button while the header menu keeps logout.
  describe('hideNavLogout', () => {
    const build = async (config: Record<string, unknown> | undefined) => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [RouterTestingModule, MDAppModule, CoreTestingModule, createBasicStoreModule(), SideNavComponent],
        providers: [
          CustomizationService,
          provideZonelessChangeDetection(),
          { provide: AuthSignalService, useValue: { sessionData: signal(config ? { config } : null), logout: () => undefined } },
        ]
      });
      const f = TestBed.createComponent(SideNavComponent);
      await f.whenStable();
      return f.componentInstance;
    };

    it('is false when the flag is unset', async () => {
      expect((await build({ enableTechPreview: false })).hideNavLogout()).toBe(false);
    });

    it('is false when there is no session yet', async () => {
      expect((await build(undefined)).hideNavLogout()).toBe(false);
    });

    it('is true when HIDE_NAV_LOGOUT is on', async () => {
      expect((await build({ hideNavLogout: true })).hideNavLogout()).toBe(true);
    });
  });

  // The 'stratos.noauth' scope means there is no session to end.
  it('offers Sign Out only while the user may log out', async () => {
    const noLogout = signal(true);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [RouterTestingModule, MDAppModule, CoreTestingModule, createBasicStoreModule(), SideNavComponent],
      providers: [
        CustomizationService,
        provideZonelessChangeDetection(),
        { provide: CurrentUserPermissionsService, useValue: { can: () => noLogout } },
      ]
    });
    const f = TestBed.createComponent(SideNavComponent);
    await f.whenStable();
    expect(f.componentInstance.canLogout()).toBe(false);
    noLogout.set(false);
    expect(f.componentInstance.canLogout()).toBe(true);
  });

  it('shows a nav item only while its gate reads false', async () => {
    const hidden = signal(true);
    fixture.componentRef.setInput('tabs', [
      { label: 'Gated', link: '/gated', hidden },
      { label: 'Open', link: '/open' },
    ]);
    await fixture.whenStable();
    const links = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.nav-item-link'))
      .map(a => a.getAttribute('href'));
    expect(links()).toEqual(['/open']);
    hidden.set(false);
    await fixture.whenStable();
    expect(links()).toEqual(['/gated', '/open']);
  });

  it('hides the "Show all menu items" debug checkbox by default', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#nav-show-all')).toBeNull();
  });

  it('shows the checkbox when the deployment config enables the debug toggle', async () => {
    const branding = TestBed.inject(StratosBrandingService);
    vi.spyOn(branding, 'getShowAllMenuItemsToggle').mockReturnValue(true);
    const enabled = TestBed.createComponent(SideNavComponent);
    await enabled.whenStable();
    expect((enabled.nativeElement as HTMLElement).querySelector('#nav-show-all')).toBeTruthy();
  });

  it('ignores a stale saved preference while the debug toggle is disabled', async () => {
    // With the checkbox hidden there is no way to switch it off — hidden nav
    // items must not leak through a leftover localStorage value.
    localStorage.setItem('stratos-show-all-menu-items', 'true');
    try {
      const f = TestBed.createComponent(SideNavComponent);
      await f.whenStable();
      expect(f.componentInstance.revealHiddenItems).toBe(false);
    } finally {
      localStorage.removeItem('stratos-show-all-menu-items');
    }
  });

  describe('menu items remember their section', () => {
    const hrefs = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('a.nav-item-link'))
      .map(a => a.getAttribute('href'));
    const visit = async (url: string) => {
      await TestBed.inject(Router).navigateByUrl(url);
      await fixture.whenStable();
    };

    beforeEach(async () => {
      TestBed.inject(Router).resetConfig([{ path: '**', component: PageStubComponent }]);
      fixture.componentRef.setInput('tabs', [
        { label: 'Home', link: '/home' },
        { label: 'Applications', link: '/applications' },
        { label: 'Workloads', link: '/applications/workloads' },
      ]);
      await fixture.whenStable();
    });

    it('opens the last page visited under an item, and the top from inside its section', async () => {
      await visit('/applications/cf/app-1/routes?page=2');
      // Inside the section: the item opens its top.
      expect(hrefs()).toEqual(['/home', '/applications', '/applications/workloads']);
      await visit('/home');
      expect(hrefs()).toEqual(['/home', '/applications/cf/app-1/routes?page=2', '/applications/workloads']);
    });

    // A page opened from a Home shortcut carries ?breadcrumbs=home. Reopened
    // from the menu it did not come from Home, so the key is left behind.
    it('reopens a page without the breadcrumb key it was opened with', async () => {
      await visit('/applications/cf/app-1/routes?breadcrumbs=home&page=2');
      await visit('/home');
      expect(hrefs()[1]).toBe('/applications/cf/app-1/routes?page=2');
    });

    it('files a page under the longest matching item and skips pages under none', async () => {
      await visit('/applications/workloads/w-1');
      await visit('/about');
      expect(hrefs()).toEqual(['/home', '/applications', '/applications/workloads/w-1']);
    });
  });
});
