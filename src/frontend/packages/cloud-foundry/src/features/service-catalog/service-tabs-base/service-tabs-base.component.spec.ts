import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, importProvidersFrom, input, provideZonelessChangeDetection, signal } from '@angular/core';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { Observable, of } from 'rxjs';
import { describe, it, expect, beforeEach } from 'vitest';

import { CoreModule, PageHeaderComponent, TabNavService } from '@stratosui/core';
import { STORE_TEST_PROVIDERS } from '@stratosui/store/testing';
import { generateCfBaseTestModulesNoShared } from '@test-framework/cf';
import { cfCurrentUserPermissionsService } from '../../../user-permissions/cf-user-permissions-checkers';
import {
  EndpointDataRegistry,
} from '../../../services/endpoint-data/endpoint-data.registry';
import {
  ServiceCatalogDataService,
} from '../../../services/endpoint-data/service-catalog-data.service';
import {
  StServiceBroker,
  StServiceOffering,
  StServicePlan,
  StServicePlanVisibility,
} from '../../../services/endpoint-data/stratos-types';
import { ServiceTabsBaseComponent } from './service-tabs-base.component';

class FakeEndpointDataService {
  serviceInstances = () => [];
  servicePlans = () => [];
  serviceBrokers = () => [];
  isLoadingServicesDetails = () => false;
  servicesDetailsLastFetched = () => new Date();
  loadServicesDetails = (): Promise<void> => Promise.resolve();
  loadServicesCounts = (): Promise<void> => Promise.resolve();
}

class FakeRegistry {
  acquire(_guid: string): unknown { return new FakeEndpointDataService(); }
  release(_guid: string): void { /* noop */ }
}

const offering = signal<StServiceOffering | null>(null);

class FakeCatalog {
  serviceOffering(_cnsi: string, _guid: string) {
    return { value: offering };
  }
  servicePlansForOffering(_cnsi: string, _guid: string): Observable<StServicePlan[]> {
    return of([]);
  }
  serviceBroker(_cnsi: string, _guid: string): Observable<StServiceBroker | null> {
    return of(null);
  }
  planVisibility(_cnsi: string, _guid: string): Observable<StServicePlanVisibility> {
    return of({ type: 'admin' });
  }
}

// The real header draws its content in a portal, outside this component
@Component({ selector: 'app-page-header', template: '<ng-content></ng-content>' })
class StubPageHeaderComponent {
  readonly tabs = input<unknown>();
  readonly tabsHeader = input<unknown>();
  readonly breadcrumbs = input<unknown>();
}

describe('ServiceTabsBaseComponent', () => {
  let component: ServiceTabsBaseComponent;
  let fixture: ComponentFixture<ServiceTabsBaseComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        ServiceTabsBaseComponent,
        CoreModule,
        NoopAnimationsModule,
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...STORE_TEST_PROVIDERS,
        importProvidersFrom(generateCfBaseTestModulesNoShared()),
        TabNavService,
        { provide: ActivatedRoute, useValue: { snapshot: { params: { endpointId: 'cf-1', serviceId: 'svc-1' } } } },
        { provide: EndpointDataRegistry, useClass: FakeRegistry },
        { provide: ServiceCatalogDataService, useClass: FakeCatalog },
        ...cfCurrentUserPermissionsService,
      ],
    }).overrideComponent(ServiceTabsBaseComponent, {
      remove: { imports: [PageHeaderComponent] },
      add: { imports: [StubPageHeaderComponent] },
    }).compileComponents();
  });

  beforeEach(async () => {
    offering.set({ name: 'p-mysql' } as StServiceOffering);
    fixture = TestBed.createComponent(ServiceTabsBaseComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // The service's name was plain text in the header, so the page had no
  // top-level heading (WCAG 1.3.1).
  it('titles the page with the service name', () => {
    expect(fixture.nativeElement.querySelector('h1')?.textContent?.trim()).toBe('p-mysql');
  });

  // Until there is a name, and when there never is one, the heading says
  // what kind of page it is: it is never empty (WCAG 1.3.1).
  it('has a page heading without the service', async () => {
    offering.set(null);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h1')?.textContent?.trim()).toBe('Service');
  });
});
