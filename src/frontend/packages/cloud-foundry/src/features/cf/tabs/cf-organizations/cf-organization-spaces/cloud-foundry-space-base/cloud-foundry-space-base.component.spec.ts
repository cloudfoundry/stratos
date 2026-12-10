import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { describe, it, expect, beforeEach } from 'vitest';
import { of } from 'rxjs';

import { TabNavService, CoreModule, ConfirmationDialogService, TailwindSnackBarService } from '@stratosui/core';
import { EntityCatalogTestModule, TEST_CATALOGUE_ENTITIES, generateStratosEntities, EntityCatalogHelper, EntityCatalogHelpers } from '@stratosui/store';
import { createEmptyStoreModule, STORE_TEST_PROVIDERS } from '@stratosui/store/testing';
import { generateCFEntities } from '../../../../../../cf-entity-generator';
import { ActiveRouteCfOrgSpace } from '../../../../cf-page.types';
import { CloudFoundrySpaceService } from '../../../../services/cloud-foundry-space.service';
import { CloudFoundryOrganizationService } from '../../../../services/cloud-foundry-organization.service';
import { CloudFoundryEndpointService } from '../../../../services/cloud-foundry-endpoint.service';
import { SpaceDataService } from '../../../../../../services/endpoint-data/space-data.service';
import { CloudFoundrySpaceBaseComponent } from './cloud-foundry-space-base.component';
import { pageHeading } from '@test-framework/cf';

describe('CloudFoundrySpaceBaseComponent', () => {
  let component: CloudFoundrySpaceBaseComponent;
  let fixture: ComponentFixture<CloudFoundrySpaceBaseComponent>;

  const mockSpaceDataService = {
    space: signal<{ guid: string; name: string; quotaGuid?: string } | null>(null),
    isLoading: signal(false),
    load: () => of(undefined),
  };

  // The CLI menu in the sub-nav reads the space's name.
  const mockSpaceService = {
    cfGuid: 'cf-guid',
    orgGuid: 'org-guid',
    spaceGuid: 'space-guid',
    spaceDataService: mockSpaceDataService,
  };

  const org = signal<{ guid: string, name: string } | null>(null);
  const mockOrgService = {
    cfGuid: 'cf-guid',
    orgGuid: 'org-guid',
    orgDataService: { org },
  };

  const mockEndpointService = {
    cfGuid: 'cf-guid',
    endpoint: signal({
      entity: {
        guid: 'cf-guid',
        name: 'Test CF',
        api_endpoint: { Host: 'api.example.com' }
      }
    }),
  };

  const mockActiveRoute = {
    cfGuid: 'cf-guid',
    orgGuid: 'org-guid',
    spaceGuid: 'space-guid'
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        createEmptyStoreModule(),
        EntityCatalogTestModule,
        CoreModule,
        NoopAnimationsModule,
        CloudFoundrySpaceBaseComponent,
      ],
      providers: [
        ...STORE_TEST_PROVIDERS,
        {
          provide: TEST_CATALOGUE_ENTITIES,
          useValue: [
            ...generateStratosEntities(),
            ...generateCFEntities()
          ]
        },
        EntityCatalogHelper,
        provideZonelessChangeDetection(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActiveRouteCfOrgSpace, useValue: mockActiveRoute },
        { provide: CloudFoundrySpaceService, useValue: mockSpaceService },
        { provide: CloudFoundryOrganizationService, useValue: mockOrgService },
        { provide: CloudFoundryEndpointService, useValue: mockEndpointService },
        TabNavService,
        ConfirmationDialogService,
        TailwindSnackBarService,
      ]
    })
      .overrideComponent(CloudFoundrySpaceBaseComponent, {
        set: {
          providers: [
            { provide: CloudFoundrySpaceService, useValue: mockSpaceService },
            { provide: CloudFoundryOrganizationService, useValue: mockOrgService },
            { provide: SpaceDataService, useValue: mockSpaceDataService },
          ]
        }
      })
      .compileComponents();

    // Set EntityCatalogHelper after TestBed is configured
    const helper = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(helper);
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(CloudFoundrySpaceBaseComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // Until there is a name, and when there never is one, the heading says
  // what kind of page it is: it is never empty (WCAG 1.3.1).
  it('has a page heading without the space', () => {
    expect(pageHeading(fixture)).toBe('Space');
  });

  // Both crumbs wait for the org: the space page names its org.
  it('links back to the endpoint\'s organizations and the org\'s spaces once the org is in', () => {
    expect(component.breadcrumbs()).toBeNull();
    org.set({ guid: 'org-guid', name: 'test-org' });
    expect(component.breadcrumbs()?.[0].breadcrumbs).toEqual([
      { value: 'Test CF', routerLink: '/cloud-foundry/cf-guid/organizations' },
      { value: 'test-org', routerLink: '/cloud-foundry/cf-guid/organizations/org-guid/spaces' },
    ]);
    org.set(null);
  });

  // The Quota tab stayed hidden (or shown) as it was when the space first
  // loaded, however the space's quota changed afterwards.
  it('shows the Quota tab once the space gets a quota, and hides it again when it loses it', async () => {
    const quotaTab = () => component.tabLinks().find(t => t.link === 'space-quota');
    expect(quotaTab()).toBeUndefined();

    mockSpaceDataService.space.set({ guid: 'space-guid', name: 's' });
    await fixture.whenStable();
    expect(quotaTab()?.isHidden?.()).toBe(true);

    mockSpaceDataService.space.set({ guid: 'space-guid', name: 's', quotaGuid: 'quota-1' });
    await fixture.whenStable();
    expect(quotaTab()?.isHidden?.()).toBe(false);

    mockSpaceDataService.space.set({ guid: 'space-guid', name: 's' });
    await fixture.whenStable();
    expect(quotaTab()?.isHidden?.()).toBe(true);
  });
});
