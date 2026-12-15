import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EntityCatalogHelper,
  EntityCatalogHelpers,
  entityCatalog,
  generateStratosEntities,
} from '@stratosui/store';
import { createBasicStoreModule, STORE_TEST_PROVIDERS } from '@stratosui/store/testing';

import { EndpointCertificatesService } from '../../core/src/features/endpoints/certificates/endpoint-certificates.service';
import { EndpointPermissionsService } from '../../core/src/features/endpoints/endpoint-permissions.service';
import {
  EndpointsSignalConfigService,
} from '../../core/src/features/endpoints/endpoints-page/endpoints-signal-config.service';
import {
  CreateEndpointCfStep1Component,
} from '../../core/src/features/endpoints/create-endpoint/create-endpoint-cf-step-1/create-endpoint-cf-step-1.component';
import { generateVulnscanEntities } from './vulnscan-endpoint';

// The scanner is reached over TLS, often with a private CA: the Register
// step must offer the CA certificate box for the type.
describe('Registering a vulnscan endpoint', () => {
  let fixture: ComponentFixture<CreateEndpointCfStep1Component>;

  beforeEach(async () => {
    (entityCatalog as any).clear();
    generateStratosEntities().forEach(entity => entityCatalog.register(entity));
    generateVulnscanEntities().forEach(entity => entityCatalog.register(entity));

    await TestBed.configureTestingModule({
      imports: [createBasicStoreModule(), CreateEndpointCfStep1Component],
      providers: [
        { provide: EndpointsSignalConfigService, useValue: { register: vi.fn(), unregister: vi.fn() } },
        { provide: EndpointPermissionsService, useValue: { canManage: vi.fn().mockReturnValue(true) } },
        {
          provide: EndpointCertificatesService,
          useValue: { decode: vi.fn().mockResolvedValue([]), checkTrust: vi.fn().mockResolvedValue([]) },
        },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParams: {}, params: { type: 'vulnscan' } } } },
        ...STORE_TEST_PROVIDERS,
        provideZonelessChangeDetection(),
      ],
    }).compileComponents();
    EntityCatalogHelpers.SetEntityCatalogHelper(TestBed.inject(EntityCatalogHelper));
    fixture = TestBed.createComponent(CreateEndpointCfStep1Component);
    await fixture.whenStable();
  });

  it('offers the CA certificate box and opens the field', async () => {
    const root: HTMLElement = fixture.nativeElement;
    expect(fixture.componentInstance.canEditTls()).toBe(true);
    expect(root.querySelector('#useCACert')).not.toBeNull();

    fixture.componentInstance.toggleCACertField();
    await fixture.whenStable();

    expect(fixture.componentInstance.showCACertField()).toBe(true);
  });

  it('does not ask for a Cloud Foundry to link to', () => {
    expect(fixture.componentInstance.linkedToCf()).toBe(false);
  });
});
