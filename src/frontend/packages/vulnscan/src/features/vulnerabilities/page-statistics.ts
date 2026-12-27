import { InjectionToken, Signal } from '@angular/core';
import { SignalListStatistics } from '@stratosui/core';
import { AppsView, SummaryView } from '@stratosui/vulnscan-core';

/** What the page has for the statistics of whichever view it shows. */
export interface PageStatistics extends SignalListStatistics {
  readonly summary: Signal<SummaryView | undefined>;
  readonly summaryReading: Signal<boolean>;
  readonly apps: Signal<AppsView | undefined>;
  readonly appsReading: Signal<boolean>;
}

export const PAGE_STATISTICS = new InjectionToken<PageStatistics>('PAGE_STATISTICS');
