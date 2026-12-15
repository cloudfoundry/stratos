import { Component } from '@angular/core';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { StratosAppSummaryCard, getAppSummaryCardsFromExtensions } from './extension-service';

describe('app summary cards', () => {
  it('returns no cards when none is declared', () => {
    // A spec file runs in its own context, so nothing is declared yet.
    expect(getAppSummaryCardsFromExtensions()).toEqual([]);
  });

  it('declared summary cards are returned in order', () => {
    @Component({ selector: 'app-first-card', template: '' })
    class FirstCard { }
    @Component({ selector: 'app-second-card', template: '' })
    class SecondCard { }

    const hidden = () => of(false);
    StratosAppSummaryCard({ hidden })(FirstCard);
    StratosAppSummaryCard()(SecondCard);

    expect(getAppSummaryCardsFromExtensions()[0].hidden).toBe(hidden);
    expect(getAppSummaryCardsFromExtensions().map(c => c.component)).toEqual([FirstCard, SecondCard]);
  });
});
