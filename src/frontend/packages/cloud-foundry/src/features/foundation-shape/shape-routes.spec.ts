import { describe, expect, it } from 'vitest';

import { StDomain, StRoute } from '../../services/endpoint-data/stratos-types';
import { routeBoards, summarizeRoutes } from './shape-routes';

const domain = (guid: string, name: string, owningOrgGuid?: string): StDomain => ({
  guid, name, internal: false, supportedProtocols: ['http'], sharedOrgGuids: [], cnsiGuid: 'cf-1',
  createdAt: '', updatedAt: '', ...(owningOrgGuid && { owningOrgGuid }),
});

const route = (guid: string, domainGuid: string, appGuids?: string[]): StRoute => ({
  guid, url: `${guid}.example.com`, host: guid, path: '', domainGuid, spaceGuid: 's1', cnsiGuid: 'cf-1',
  createdAt: '', updatedAt: '', ...(appGuids && { appGuids }),
});

describe('summarizeRoutes', () => {
  const domains = [domain('d1', 'apps.example.com'), domain('d2', 'corp.example.com', 'o1'), domain('d3', 'idle.example.com')];
  const routes = [
    route('r1', 'd1', ['a1']),
    route('r2', 'd1', ['a1', 'a2']),
    route('r3', 'd1'),
    route('r4', 'd2', ['a3', 'a3', 'a4']),
  ];
  const summary = summarizeRoutes(routes, domains);

  it('counts routes per domain, keeping domains that hold none', () => {
    expect(summary.domains).toEqual([
      { guid: 'd1', name: 'apps.example.com', scope: 'shared', routes: 3 },
      { guid: 'd2', name: 'corp.example.com', scope: 'private', routes: 1 },
      { guid: 'd3', name: 'idle.example.com', scope: 'shared', routes: 0 },
    ]);
  });

  it('lists routes with more than one destination, most first', () => {
    expect(summary.multiDestination).toEqual([
      { guid: 'r4', url: 'r4.example.com', destinations: 3 },
      { guid: 'r2', url: 'r2.example.com', destinations: 2 },
    ]);
  });

  it('tallies routes by destination count and counts them all', () => {
    expect(summary.byDestinations).toEqual({ '0': 1, '1': 1, '2+': 2 });
    expect(summary.routeCount).toBe(4);
  });

  it('does not count a route whose domain is unknown against any domain', () => {
    const odd = summarizeRoutes([route('r9', 'gone')], domains);
    expect(odd.domains.every(d => d.routes === 0)).toBe(true);
    expect(odd.routeCount).toBe(1);
  });
});

describe('routeBoards', () => {
  const summary = summarizeRoutes(
    [route('r1', 'd1', ['a1', 'a2']), route('r2', 'd1'), route('r3', 'd2', ['a1'])],
    [domain('d1', 'apps.example.com'), domain('d2', 'corp.example.com', 'o1'), domain('d3', 'idle.example.com')]
  );
  const boards = routeBoards('cf-1', summary);

  it('ranks domains by routes, leaving out the ones with none', () => {
    expect(boards.domainsByRoutes.map(r => [r.name, r.value, r.pct])).toEqual([
      ['apps.example.com', 2, 100],
      ['corp.example.com', 1, 50],
    ]);
  });

  it('ranks the routes that have more than one destination', () => {
    expect(boards.routesByDestinations.map(r => [r.name, r.value])).toEqual([['r1.example.com', 2]]);
  });

  it('links each row to the endpoint routes tab', () => {
    expect(boards.domainsByRoutes[0].link).toEqual(['/cloud-foundry', 'cf-1', 'routes']);
  });
});
