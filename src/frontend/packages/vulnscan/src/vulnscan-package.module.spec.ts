import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { StratosTabType, getAppSummaryCardsFromExtensions, getTabsFromExtensions } from '@stratosui/core';
import { entityCatalog } from '@stratosui/store';

import { AppCardComponent } from './features/app-card/app-card.component';
import { VulnscanPackageModule } from './vulnscan-package.module';

describe('VulnscanPackageModule', () => {
  // The app imports only this module from the package, so it must register
  // the endpoint type.
  it('registers the vulnscan endpoint type', () => {
    TestBed.configureTestingModule({ imports: [VulnscanPackageModule] });
    TestBed.inject(VulnscanPackageModule);

    expect(entityCatalog.getEndpoint('vulnscan', '')).toBeDefined();
  });

  it('adds the app tab and the Summary card', () => {
    TestBed.configureTestingModule({ imports: [VulnscanPackageModule] });
    TestBed.inject(VulnscanPackageModule);

    expect(getTabsFromExtensions(StratosTabType.Application).map(t => t.label)).toContain('Vulnerabilities');
    expect(getAppSummaryCardsFromExtensions().map(c => c.component)).toContain(AppCardComponent);
  });
});
