import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { describe, it, expect } from 'vitest';

import { CloudFoundryService } from './data-services/cloud-foundry.service';
import { cfListBreadcrumbLead } from './cf-list-breadcrumb';

describe('cfListBreadcrumbLead', () => {
  // Inner pages lead back to the endpoint list, but only while there is a
  // list: with one endpoint the list page opens that endpoint again.
  it('leads an inner Cloud Foundry trail to the endpoint list while there is more than one endpoint', () => {
    const available = signal<unknown[]>([{}, {}]);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: CloudFoundryService, useValue: { availableCFEndpoints: available } },
      ]
    });
    const lead = TestBed.runInInjectionContext(cfListBreadcrumbLead);
    const list = { value: 'Cloud Foundry', routerLink: '/cloud-foundry' };
    expect(lead('/cloud-foundry/guid/organizations')).toEqual(list);
    expect(lead('/cloud-foundry/guid/summary')).toEqual(list);
    expect(lead('/cloud-foundry')).toBeNull();
    expect(lead('/applications')).toBeNull();
    available.set([{}]);
    expect(lead('/cloud-foundry/guid/organizations')).toBeNull();
  });
});
