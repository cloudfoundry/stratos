import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EndpointDataRegistry } from '../../../../cloud-foundry/src/services/endpoint-data/endpoint-data.registry';
import { VULNSCAN_ENDPOINTS } from './endpoints';
import { StratosVulnscanPlaces } from './places';

function fakeEndpoint() {
  return {
    orgs: () => [{ guid: 'o1', name: 'Org one', status: '', quotaGuid: '', labels: {} }],
    spaces: () => [{ guid: 's1', name: 'Space one', orgGuid: 'o1' }],
    apps: () => [{ guid: 'p1', name: 'App one', spaceGuid: 's1' }],
    loadOrgs: vi.fn(() => of(undefined)),
    loadSpaces: vi.fn(() => of(undefined)),
    loadApps: vi.fn(() => of(undefined)),
    isLoadingOrgs: signal(false),
    isLoadingSpaces: signal(false),
    isLoadingApps: signal(false),
  };
}

const connected = signal(true);

describe('StratosVulnscanPlaces', () => {
  beforeEach(() => {
    connected.set(true);
    TestBed.configureTestingModule({
      providers: [{ provide: VULNSCAN_ENDPOINTS, useValue: { find: () => ({ name: 'CF one', connected: connected() }) } }],
    });
  });

  // A failed load stays in the lists Stratos shares: the home page then
  // shows no numbers after the CF is connected.
  it('asks nothing of a CF that is not connected, until it is', () => {
    connected.set(false);
    const endpoint = fakeEndpoint();
    TestBed.configureTestingModule({ providers: [{ provide: EndpointDataRegistry, useValue: { acquire: () => endpoint } }] });
    const places = TestBed.inject(StratosVulnscanPlaces);
    const orgs = computed(() => places.orgs('cf1'));

    expect(orgs()).toEqual([]);
    expect(places.loading('orgs', 'cf1')).toBe(false);
    expect(endpoint.loadOrgs).not.toHaveBeenCalled();

    connected.set(true);
    expect(orgs()).toEqual([{ guid: 'o1', name: 'Org one' }]);
    expect(endpoint.loadOrgs).toHaveBeenCalledTimes(1);
  });

  it('lists a CF\'s orgs, spaces and apps from Stratos, loading each list once', () => {
    const endpoint = fakeEndpoint();
    const acquire = vi.fn(() => endpoint);
    TestBed.configureTestingModule({ providers: [{ provide: EndpointDataRegistry, useValue: { acquire } }] });
    const places = TestBed.inject(StratosVulnscanPlaces);

    // Read inside a computed, as the filter bar reads them.
    const orgs = computed(() => places.orgs('cf1'));
    expect(orgs()).toEqual([{ guid: 'o1', name: 'Org one' }]);
    expect(places.orgs('cf1')).toHaveLength(1);
    expect(places.spaces('cf1')).toEqual([{ guid: 's1', name: 'Space one', org: 'o1' }]);
    expect(places.apps('cf1')).toEqual([{ guid: 'p1', name: 'App one', space: 's1' }]);

    expect(acquire).toHaveBeenCalledTimes(1);
    expect(endpoint.loadOrgs).toHaveBeenCalledTimes(1);
    expect(endpoint.loadSpaces).toHaveBeenCalledTimes(1);
    expect(endpoint.loadApps).toHaveBeenCalledTimes(1);
  });

  // A CF reconnected since has lists to give. The lists Stratos has it
  // gives at once, so only one that failed or was empty is read again.
  it('asks for the lists again on the next visit, and not before', () => {
    const endpoint = fakeEndpoint();
    const acquire = vi.fn(() => endpoint);
    TestBed.configureTestingModule({ providers: [{ provide: EndpointDataRegistry, useValue: { acquire } }] });
    const places = TestBed.inject(StratosVulnscanPlaces);
    const orgs = computed(() => [places.orgs('cf1'), places.loading('orgs', 'cf1')]);
    orgs();

    // The load ends without a list, as one that fails does.
    endpoint.isLoadingOrgs.set(true);
    orgs();
    endpoint.isLoadingOrgs.set(false);
    orgs();
    expect(endpoint.loadOrgs).toHaveBeenCalledTimes(1);

    places.visit();
    expect(endpoint.loadOrgs).toHaveBeenCalledTimes(1);
    places.orgs('cf1');
    places.orgs('cf1');
    expect(endpoint.loadOrgs).toHaveBeenCalledTimes(2);
    expect(acquire).toHaveBeenCalledTimes(1);
  });

  it('says whether a list is loading, and starts its load if need be', () => {
    const endpoint = fakeEndpoint();
    endpoint.loadSpaces.mockImplementation(() => {
      endpoint.isLoadingSpaces.set(true);
      return of(undefined);
    });
    TestBed.configureTestingModule({ providers: [{ provide: EndpointDataRegistry, useValue: { acquire: () => endpoint } }] });
    const places = TestBed.inject(StratosVulnscanPlaces);

    const spaces = computed(() => places.loading('spaces', 'cf1'));
    expect(spaces()).toBe(true);
    expect(places.loading('orgs', 'cf1')).toBe(false);
    expect(places.loading('apps', 'cf1')).toBe(false);
    endpoint.isLoadingSpaces.set(false);
    expect(spaces()).toBe(false);
    places.spaces('cf1');
    expect(endpoint.loadSpaces).toHaveBeenCalledTimes(1);
  });
});
