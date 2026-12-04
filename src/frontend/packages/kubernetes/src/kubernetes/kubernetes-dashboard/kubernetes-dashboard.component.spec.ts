import { HttpClient, HttpHandler } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute } from '@angular/router';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { TabNavService } from '@stratosui/core';
import { STORE_TEST_PROVIDERS, createBasicStoreModule } from '@stratosui/store/testing';
import {
  entityCatalog,
  TestEntityCatalog,
  generateStratosEntities,
  EntityCatalogProvidersModule,
  EntityCatalogHelper,
  EntityCatalogHelpers
} from '@stratosui/store';
import { kubeEntityCatalog } from '../kubernetes-entity-generator';
import { KubernetesDashboardTabComponent } from './kubernetes-dashboard.component';

describe('KubernetesDashboardTabComponent', () => {
  let component: KubernetesDashboardTabComponent;
  let fixture: ComponentFixture<KubernetesDashboardTabComponent>;

  beforeEach(async () => {
    // Manually register catalog entities before TestBed setup
    const testEntityCatalog = entityCatalog as TestEntityCatalog;
    testEntityCatalog.clear();
    const entities = [
      ...generateStratosEntities(),
      ...kubeEntityCatalog.allKubeEntities(),
    ];
    entities.forEach(entity => entityCatalog.register(entity));


    await TestBed.configureTestingModule({
      imports: [
        createBasicStoreModule(),
        EntityCatalogProvidersModule,
        KubernetesDashboardTabComponent,
      ],
      providers: [
        ...STORE_TEST_PROVIDERS,
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: {
                endpointId: 'test-endpoint-guid'
              },
              queryParams: {}
            }
          }
        },
        TabNavService,
        HttpClient,
        HttpHandler,
        provideZonelessChangeDetection(),
        provideNoopAnimations(),
      ]
    }).compileComponents();

    // Initialize EntityCatalogHelper for Angular 20 compatibility
    const helper = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(helper);
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(KubernetesDashboardTabComponent);
    component = fixture.componentInstance;
    // Don't trigger change detection to prevent iframe from attempting to load
    // The iframe would trigger fetch requests that we don't want in tests
    // fixture.detectChanges();
  });

  afterEach(() => {
    // Clean up any pending timers from checkPageLoad setTimeout
    vi.clearAllTimers();

    // Destroy fixture to clean up DOM and subscriptions
    if (fixture) {
      fixture.destroy();
    }
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should initialize with correct endpoint guid', () => {
    expect(component.kubeEndpointService.baseKube.guid).toBe('test-endpoint-guid');
  });

  it('should set loading state initially', () => {
    expect(component.isLoading()).toBe(true);
  });

  it('should not have error state initially', () => {
    expect(component.hasError()).toBe(false);
  });

  it('gives the dashboard frame a title', async () => {
    await fixture.whenStable();
    const frame = (fixture.nativeElement as HTMLElement).querySelector('iframe#kubedash');
    expect(frame).toBeTruthy();
    expect(frame!.getAttribute('title')).toBe('Kubernetes dashboard');
  });
});
