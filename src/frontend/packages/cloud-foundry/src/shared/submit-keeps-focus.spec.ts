import { provideZonelessChangeDetection, signal, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, TailwindDialogRef, TailwindSnackBarService } from '@stratosui/core';
import { firstValueFrom, of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ShareDomainOrgsDialogComponent } from '../features/cf/domains/share-domain-orgs-dialog.component';
import { EntitleIsoSegmentOrgsDialogComponent } from '../features/cf/isolation-segments/entitle-iso-segment-orgs-dialog.component';
import { ApplyQuotaToOrgsDialogComponent } from '../features/cf/quota-definition/apply-quota-to-orgs-dialog.component';
import { BindSecurityGroupSpacesDialogComponent } from '../features/cf/tabs/cf-security-groups/bind-security-group-spaces-dialog.component';
import { ShareServiceInstanceDialogComponent } from '../features/services/service-instance-summary/share-service-instance-dialog.component';
import { DomainDataService } from '../services/endpoint-data/domain-data.service';
import { EndpointDataRegistry } from '../services/endpoint-data/endpoint-data.registry';
import { IsolationSegmentDataService } from '../services/endpoint-data/isolation-segment-data.service';
import { QuotaDataService } from '../services/endpoint-data/quota-data.service';
import { ServiceCatalogDataService } from '../services/endpoint-data/service-catalog-data.service';
import { CfSecurityGroupsSignalConfigService } from './signal-list-configs/cf-security-groups/cf-security-groups-signal-config.service';

// The dialog stays open when the write fails. A submit button that is disabled
// while it waits has dropped the keyboard focus to the page by then (WCAG 2.4.3).
describe('a dialog submit button keeps focus while it waits', () => {
  it.each<[string, Type<unknown>, Type<unknown>, string]>([
    ['Share domain', ShareDomainOrgsDialogComponent, DomainDataService, 'shareDomainWithOrgs'],
    ['Entitle isolation segment', EntitleIsoSegmentOrgsDialogComponent, IsolationSegmentDataService, 'entitleOrgsToIsoSegment'],
    ['Apply quota', ApplyQuotaToOrgsDialogComponent, QuotaDataService, 'applyOrgQuotaToOrgs'],
    ['Bind security group', BindSecurityGroupSpacesDialogComponent, CfSecurityGroupsSignalConfigService, 'bindSpaces'],
    ['Share service instance', ShareServiceInstanceDialogComponent, ServiceCatalogDataService, 'shareServiceInstanceWithSpaces'],
  ])('%s', async (_name, dialog, service, method) => {
    const answer = new Subject<void>();
    const write = vi.fn(() => method === 'bindSpaces' ? firstValueFrom(answer) : answer);
    const rows = signal([{ guid: 'x-1', name: 'one', orgGuid: 'o-1' }]);
    const idle = signal(false);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: MAT_DIALOG_DATA, useValue: { cfGuid: 'cf-1' } },
        { provide: TailwindDialogRef, useValue: { close: vi.fn() } },
        { provide: TailwindSnackBarService, useValue: { show: vi.fn(), error: vi.fn() } },
        { provide: service, useValue: { [method]: write } },
        {
          provide: EndpointDataRegistry,
          useValue: {
            acquire: () => ({
              orgs: rows, spaces: rows, isLoadingOrgs: idle, isLoadingSpaces: idle,
              loadOrgs: () => of([]), loadSpaces: () => of([]),
            }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(dialog);
    await fixture.whenStable();
    (fixture.componentInstance as { toggle(guid: string): void }).toggle('x-1');
    await fixture.whenStable();

    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[data-test$="-submit"]')!;
    button.click();
    await fixture.whenStable();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();
    expect(write).toHaveBeenCalledTimes(1);

    answer.error(new Error('refused'));
    await fixture.whenStable();
    expect(button.getAttribute('aria-disabled')).toBeNull();
  });
});
