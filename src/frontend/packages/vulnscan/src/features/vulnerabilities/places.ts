import { Injectable, InjectionToken, inject, untracked } from '@angular/core';
import { FoundationId } from '@stratosui/vulnscan-core';

import { EndpointDataRegistry } from '../../../../cloud-foundry/src/services/endpoint-data/endpoint-data.registry';
import type { EndpointDataService } from '../../../../cloud-foundry/src/services/endpoint-data/endpoint-data.service';
import { VULNSCAN_ENDPOINTS } from './endpoints';
import type { PlaceKind } from './filters';

export interface Place {
  guid: string;
  name: string;
}

/**
 * The orgs, spaces and apps of a CF the viewer can pick from, with their
 * names. Each call reads signals, so a computed that calls it follows the
 * lists as they load. A CF that is not connected has none.
 */
export interface VulnscanPlaces {
  orgs(cf: FoundationId): Place[];
  spaces(cf: FoundationId): (Place & { org: string })[];
  apps(cf: FoundationId): (Place & { space: string })[];
  /** Whether the list is still being read, so a place not in it may yet come. */
  loading(kind: PlaceKind, cf: FoundationId): boolean;
  /**
   * The viewer opens the page. Each list is loaded at its first read of a
   * visit, so one that failed, or that a CF connected since can give, is
   * loaded again then, and not over and over while the page is open.
   */
  visit(): void;
}

/** Stratos's own lists of a CF's orgs, spaces and apps. */
@Injectable({ providedIn: 'root' })
export class StratosVulnscanPlaces implements VulnscanPlaces {
  private readonly registry = inject(EndpointDataRegistry);
  private readonly known = inject(VULNSCAN_ENDPOINTS);
  private readonly endpoints = new Map<FoundationId, EndpointDataService>();
  private readonly asked = new Set<string>();

  // Stratos keeps a list it has loaded, and gives it without a request.
  visit(): void {
    this.asked.clear();
  }

  orgs(cf: FoundationId): Place[] {
    return (this.endpoint(cf, 'orgs')?.orgs() ?? []).map(o => ({ guid: o.guid, name: o.name }));
  }

  spaces(cf: FoundationId): (Place & { org: string })[] {
    return (this.endpoint(cf, 'spaces')?.spaces() ?? []).map(s => ({ guid: s.guid, name: s.name, org: s.orgGuid }));
  }

  apps(cf: FoundationId): (Place & { space: string })[] {
    return (this.endpoint(cf, 'apps')?.apps() ?? []).map(a => ({ guid: a.guid, name: a.name, space: a.spaceGuid }));
  }

  loading(kind: PlaceKind, cf: FoundationId): boolean {
    const eds = this.endpoint(cf, kind);
    return !!eds && { orgs: eds.isLoadingOrgs, spaces: eds.isLoadingSpaces, apps: eds.isLoadingApps }[kind]();
  }

  // The first read of a list in a visit starts its load. That writes the endpoint's
  // loading signals, so it runs untracked: a computed may be the reader.
  // Without a connection the load fails, and every page of Stratos that
  // shows these lists then has that failure.
  private endpoint(cf: FoundationId, kind: PlaceKind): EndpointDataService | undefined {
    if (!this.known.find(cf)?.connected) {
      return undefined;
    }
    return untracked(() => {
      let eds = this.endpoints.get(cf);
      if (!eds) {
        eds = this.registry.acquire(cf);
        this.endpoints.set(cf, eds);
      }
      const key = `${cf}:${kind}`;
      if (!this.asked.has(key)) {
        this.asked.add(key);
        const load = { orgs: () => eds.loadOrgs(), spaces: () => eds.loadSpaces(), apps: () => eds.loadApps() }[kind];
        load().subscribe();
      }
      return eds;
    });
  }
}

export const VULNSCAN_PLACES = new InjectionToken<VulnscanPlaces>('VULNSCAN_PLACES', {
  providedIn: 'root',
  factory: () => inject(StratosVulnscanPlaces),
});
