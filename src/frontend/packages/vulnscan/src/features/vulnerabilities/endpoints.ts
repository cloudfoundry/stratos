import { Injectable, InjectionToken, inject } from '@angular/core';
import { EndpointsDataService } from '@stratosui/store';
import { FoundationId } from '@stratosui/vulnscan-core';

/** What Stratos knows of a CF endpoint that no scanner answers for here. */
export interface KnownEndpoint {
  name: string;
  connected: boolean;
}

export interface VulnscanEndpoints {
  /** The CF endpoint Stratos has registered under this id, if any. */
  find(id: FoundationId): KnownEndpoint | undefined;
}

@Injectable({ providedIn: 'root' })
export class StratosVulnscanEndpoints implements VulnscanEndpoints {
  private readonly endpoints = inject(EndpointsDataService);

  find(id: FoundationId): KnownEndpoint | undefined {
    const endpoint = this.endpoints.endpoints().get(id);
    if (!endpoint || endpoint.cnsi_type !== 'cf') {
      return undefined;
    }
    return { name: endpoint.name, connected: endpoint.connectionStatus === 'connected' };
  }
}

export const VULNSCAN_ENDPOINTS = new InjectionToken<VulnscanEndpoints>('VULNSCAN_ENDPOINTS', {
  providedIn: 'root',
  factory: () => inject(StratosVulnscanEndpoints),
});
