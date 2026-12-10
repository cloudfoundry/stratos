import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, RouterOutlet } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { CoreTestingModule } from '@test-framework';
import { TabNavService } from '../../../tab-nav.service';
import { PageHeaderComponent } from './page-header.component';
import { ShowPageHeaderComponent } from './show-page-header/show-page-header.component';

@Component({
  template: `
    <app-page-header [tabs]="tabs" tabsHeader="Parent"><h1>Parent</h1></app-page-header>
    <router-outlet></router-outlet>`,
  imports: [PageHeaderComponent, RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ParentPageComponent {
  tabs = [{ link: 'plain', label: 'Plain' }];
}

@Component({
  template: '<app-page-header><h1>Child</h1></app-page-header>',
  imports: [PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ChildPageComponent { }

@Component({ template: '', changeDetection: ChangeDetectionStrategy.OnPush })
class PlainComponent { }

// A page with its own header, in the outlet of a page that has one too (a
// quota, in a Cloud Foundry's tabs).
describe('PageHeaderComponent in a page within a page', () => {
  let harness: RouterTestingHarness;
  let shown: ComponentFixture<ShowPageHeaderComponent>;
  let tabNav: TabNavService;

  const go = async (url: string) => {
    await harness.navigateByUrl(url);
    await harness.fixture.whenStable();
    await shown.whenStable();
  };
  const heading = () => (shown.nativeElement as HTMLElement).querySelector('h1')?.textContent;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [CoreTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          {
            path: 'parent', component: ParentPageComponent, children: [
              { path: 'plain', component: PlainComponent },
              { path: 'child', component: ChildPageComponent },
            ],
          },
          { path: 'other', component: PlainComponent },
        ]),
      ],
    });
    tabNav = TestBed.inject(TabNavService);
    harness = await RouterTestingHarness.create();
    shown = TestBed.createComponent(ShowPageHeaderComponent);
  });

  it('shows the inner header when both pages load together', async () => {
    await go('/parent/child');
    expect(heading()).toBe('Child');
  });

  it('gives the header back to the outer page', async () => {
    await go('/parent/child');
    await go('/parent/plain');
    expect(heading()).toBe('Parent');
    await go('/parent/child');
    expect(heading()).toBe('Child');
  });

  it('leaves no header or tabs behind', async () => {
    await go('/parent/child');
    expect(tabNav.tabNavs()?.map(tab => tab.label)).toEqual(['Plain']);
    await go('/other');
    expect(heading()).toBeUndefined();
    expect(tabNav.tabNavs()).toBeUndefined();
    expect(tabNav.tabHeader()).toBeUndefined();
  });
});
