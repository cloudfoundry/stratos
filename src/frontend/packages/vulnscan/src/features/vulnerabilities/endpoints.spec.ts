import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { EndpointModel, EndpointsDataService } from '@stratosui/store';

import { StratosVulnscanEndpoints } from './endpoints';

describe('StratosVulnscanEndpoints', () => {
  it('names a registered CF endpoint and says whether it is connected', () => {
    const endpoint = (guid: string, cnsi_type: string, connectionStatus: string) =>
      [guid, { guid, name: `name ${guid}`, cnsi_type, connectionStatus } as unknown as EndpointModel] as const;
    const endpoints = signal(new Map([
      endpoint('cf1', 'cf', 'connected'),
      endpoint('cf2', 'cf', 'disconnected'),
      endpoint('k1', 'k8s', 'connected'),
    ]));
    TestBed.configureTestingModule({ providers: [{ provide: EndpointsDataService, useValue: { endpoints } }] });
    const known = TestBed.inject(StratosVulnscanEndpoints);

    expect(known.find('cf1')).toEqual({ name: 'name cf1', connected: true });
    expect(known.find('cf2')).toEqual({ name: 'name cf2', connected: false });
    // Only CF endpoints count.
    expect(known.find('k1')).toBeUndefined();
    expect(known.find('none')).toBeUndefined();
  });
});
