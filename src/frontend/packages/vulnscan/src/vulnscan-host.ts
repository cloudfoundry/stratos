import { InjectionToken, inject } from '@angular/core';
import { VulnscanHost } from '@stratosui/vulnscan-core';

import { StratosVulnscanHost } from './stratos-host';

/** The host the pages talk through: Stratos's own, or a fake in specs. */
export const VULNSCAN_HOST = new InjectionToken<VulnscanHost>('VULNSCAN_HOST', {
  providedIn: 'root',
  factory: () => inject(StratosVulnscanHost),
});
