import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildTimings,
  flattenTimings,
  medianOf,
  serverMsFor,
  summarizeSamples,
  TIMING_SAMPLES,
  timingRows,
} from './shape-timings';

const entry = (name: string, startTime: number, requestStart: number, responseStart: number) =>
  ({ name, startTime, requestStart, responseStart }) as PerformanceResourceTiming;

describe('serverMsFor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads responseStart - requestStart from the latest entry of that URL begun after the request started', () => {
    vi.spyOn(performance, 'getEntriesByName').mockReturnValue([
      entry('http://x/a', 10, 11, 20), // before the request: ignored
      entry('http://x/a', 100, 101, 161),
    ]);
    expect(serverMsFor('http://x/a', 50)).toBe(60);
  });

  it('is undefined when the entry is missing or carries zero timestamps (cross-origin or buffer full)', () => {
    vi.spyOn(performance, 'getEntriesByName').mockReturnValue([]);
    expect(serverMsFor('http://x/a', 0)).toBeUndefined();
    vi.spyOn(performance, 'getEntriesByName').mockReturnValue([entry('http://x/a', 100, 0, 0)]);
    expect(serverMsFor('http://x/a', 50)).toBeUndefined();
  });
});

describe('medianOf and summarizeSamples', () => {
  it('takes the median of the totals and of the server times', () => {
    expect(medianOf([5, 1, 3])).toBe(3);
    const side = summarizeSamples([
      { ms: 30, serverMs: 20 },
      { ms: 10, serverMs: 8 },
      { ms: 20, serverMs: 12 },
    ]);
    expect(side).toEqual({ ms: 20, serverMs: 12 });
  });

  it('drops the server time when any sample lacks it, so the median never mixes sources', () => {
    expect(summarizeSamples([{ ms: 1, serverMs: 1 }, { ms: 2 }, { ms: 3, serverMs: 3 }])).toEqual({ ms: 2 });
  });
});

const measured = {
  samples: TIMING_SAMPLES,
  cspNonce: true,
  fetchedAt: new Date(),
  resources: {
    organizations: {
      scope: 'first_page' as const,
      raw: { ms: 884.4, serverMs: 800.2 },
      native: { ms: 13200.6, serverMs: 13000.1 },
    },
    routes: { scope: 'full_drain' as const, raw: { ms: 400 }, native: { ms: 900 } },
  },
};

describe('buildTimings', () => {
  it('is undefined with nothing measured', () => {
    expect(buildTimings(undefined, undefined)).toBeUndefined();
    expect(buildTimings(undefined, {})).toBeUndefined();
  });

  it('exports rounded rows with the method per row, the sample count and the CSP nonce flag', () => {
    expect(buildTimings(measured, { orgs_drain: 1234.6 })).toEqual({
      samples: 5,
      csp_nonce: true,
      resources: {
        organizations: {
          scope: 'first_page',
          method: 'resource-timing',
          raw_ms: 884,
          native_ms: 13201,
          raw_server_ms: 800,
          native_server_ms: 13000,
        },
        routes: { scope: 'full_drain', method: 'wall-clock', raw_ms: 400, native_ms: 900 },
      },
      operations_ms: { orgs_drain: 1235 },
    });
  });

  it('carries operations alone when the cost baseline never ran', () => {
    expect(buildTimings(undefined, { totals: 80 })).toEqual({ operations_ms: { totals: 80 } });
  });
});

describe('flattenTimings', () => {
  it('pairs raw and native per resource and prefixes operations, for the comparison and the sheets', () => {
    const flat = flattenTimings(buildTimings(measured, { orgs_drain: 1000 }));
    expect(flat).toMatchObject({
      timing_samples: 5,
      csp_nonce: true,
      organizations_raw_ms: 884,
      organizations_native_ms: 13201,
      organizations_raw_server_ms: 800,
      routes_raw_ms: 400,
      operation_orgs_drain_ms: 1000,
    });
    expect(flat).not.toHaveProperty('routes_raw_server_ms');
    expect(flattenTimings(undefined)).toEqual({});
  });
});

describe('timingRows', () => {
  it('lays resources out as a table, then the facts, empty cells where a server time is absent', () => {
    expect(timingRows(buildTimings(measured, { orgs_drain: 1000 }))).toEqual([
      ['resource', 'scope', 'method', 'raw_ms', 'native_ms', 'raw_server_ms', 'native_server_ms'],
      ['organizations', 'first_page', 'resource-timing', 884, 13201, 800, 13000],
      ['routes', 'full_drain', 'wall-clock', 400, 900, '', ''],
      [],
      ['fact', 'value'],
      ['samples', 5],
      ['csp_nonce', 'true'],
      ['operation_orgs_drain_ms', 1000],
    ]);
    expect(timingRows(buildTimings(undefined, { totals: 80 }))).toEqual([['fact', 'value'], ['operation_totals_ms', 80]]);
    expect(timingRows(undefined)).toEqual([]);
  });
});
