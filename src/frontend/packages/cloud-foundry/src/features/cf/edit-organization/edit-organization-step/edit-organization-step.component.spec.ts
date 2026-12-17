import { readFileSync } from 'fs';
import { join } from 'path';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, importProvidersFrom } from '@angular/core';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, ActivatedRoute, Router } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { cfCurrentUserPermissionsService } from '@stratosui/cloud-foundry';
import { StepComponent } from '@stratosui/core';
import { TEST_CATALOGUE_ENTITIES, generateStratosEntities, EntityCatalogTestModule, EntityCatalogHelper, EntityCatalogHelpers } from '@stratosui/store';
import { STORE_TEST_PROVIDERS, testSCFEndpointGuid } from '@stratosui/store/testing';
import { generateCFEntities, generateTestCfEndpointServiceProvider, CloudFoundryOrganizationServiceMock } from '@test-framework/cf';
import { CnsiOrgsSource } from '../../../../services/data-sources/cnsi-orgs-source';
import { CloudFoundryOrganizationService } from '../../services/cloud-foundry-organization.service';
import { CloudFoundryUserProvidedServicesService } from '../../../../shared/services/cloud-foundry-user-provided-services.service';
import { EndpointDataRegistry } from '../../../../services/endpoint-data/endpoint-data.registry';
import { StOrg } from '../../../../services/endpoint-data/stratos-types';
import { EditOrganizationStepComponent } from './edit-organization-step.component';

describe('EditOrganizationStepComponent', () => {
  let component: EditOrganizationStepComponent;
  let fixture: ComponentFixture<EditOrganizationStepComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        EditOrganizationStepComponent,
      ],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        ...STORE_TEST_PROVIDERS,
        importProvidersFrom(
          EntityCatalogTestModule
        ),
        {
          provide: TEST_CATALOGUE_ENTITIES,
          useValue: [
            ...generateStratosEntities(),
            ...generateCFEntities()
          ]
        },
        ...cfCurrentUserPermissionsService,
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: { endpointId: testSCFEndpointGuid },
              queryParams: {}
            }
          }
        },
        generateTestCfEndpointServiceProvider(),
        { provide: CloudFoundryOrganizationService, useClass: CloudFoundryOrganizationServiceMock },
        CloudFoundryUserProvidedServicesService,
      ]
    })
      .compileComponents();

    // Initialize Entity Catalog Helper AFTER compileComponents
    const ech = TestBed.inject(EntityCatalogHelper);
    EntityCatalogHelpers.SetEntityCatalogHelper(ech);
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(EditOrganizationStepComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => vi.restoreAllMocks());

  it('should create', () => {
    expect(component).toBeTruthy();
  });
  // app-form-field shows a field's <app-error> text as its error line.
  it('says a taken organization name exists', async () => {
    TestBed.inject(EndpointDataRegistry).acquire(testSCFEndpointGuid).addOrg({ name: 'taken' } as StOrg);
    const host: HTMLElement = fixture.nativeElement;
    const input = host.querySelector<HTMLInputElement>('input[formcontrolname="orgName"]')!;
    input.value = 'taken';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();

    const id = input.getAttribute('aria-errormessage');
    expect(id && host.querySelector(`#${id}`)?.textContent?.trim()).toBe(
      'An organization with this name already exists. Please enter a different one.'
    );
  });

  // The status is known only once the organization has loaded: an update made
  // before that must not carry one.
  it('does not send the suspended status before the organization has loaded', async () => {
    const update = vi.spyOn(CnsiOrgsSource.prototype, 'update').mockResolvedValue({} as StOrg);
    fixture.componentRef.setInput('redirectUrl', '/done');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    component.orgName.setValue('renamed');
    await component.signalHandle.submit!();
    expect(update).toHaveBeenCalledWith(component.orgGuid, { name: 'renamed' });
  });

  it('sends the suspended status once the organization has loaded', async () => {
    const update = vi.spyOn(CnsiOrgsSource.prototype, 'update').mockResolvedValue({} as StOrg);
    fixture.componentRef.setInput('redirectUrl', '/done');
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    component.status.set(true);
    (component as unknown as { orgLoaded: { set(v: boolean): void } }).orgLoaded.set(true);
    component.orgName.setValue('renamed');
    await component.signalHandle.submit!();
    expect(update).toHaveBeenCalledWith(component.orgGuid, { name: 'renamed', suspended: false });
  });

  // nginx's own 502 page, as a proxy in front of Stratos sends it.
  it('keeps an error page\'s heading after its lead-in when the update fails', async () => {
    const page = readFileSync(join(import.meta.dirname, '../../../../../../store/src/testdata/upstream-errors/nginx-502.body'), 'utf8');
    vi.spyOn(CnsiOrgsSource.prototype, 'update')
      .mockRejectedValue(new HttpErrorResponse({ error: page, status: 502, statusText: 'Bad Gateway' }));
    const stepRef = TestBed.createComponent(StepComponent).componentRef;
    stepRef.setInput('signalHandle', component.signalHandle);
    const step = stepRef.instance;

    const result = await step.invokeNext();

    expect(result.success).toBe(false);
    expect(result.message).toBe('Failed to update organization: 502 Bad Gateway\nnginx/1.28.0');
    expect(result.messagePieces).toEqual([
      { text: 'Failed to update organization: ', style: 'text' },
      { text: '502 Bad Gateway', style: 'heading' },
      { text: '\nnginx/1.28.0', style: 'text' },
    ]);
  });
});
