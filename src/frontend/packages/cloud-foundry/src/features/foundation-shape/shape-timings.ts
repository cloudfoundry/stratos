/**
 * Backend cost baseline and operation durations for the foundation shape
 * page (GH #5702): the pure parts — reading Resource Timing, the median, and
 * the export projection. The requests live in ShapeMeasureService.
 */

/** Sequential timed reads behind every figure; each side of each resource is read this many times. */
export const TIMING_SAMPLES = 5;
/** The native handlers' first-page size (STRATOS_CF_PER_PAGE default), so both sides read the same page. */
export const TIMING_PAGE_SIZE = 500;

/**
 * Resources read both ways. `raw` is the CAPI path through the passthrough
 * proxy, `native` the console handler. Routes have no paged native read (the
 * handler drains every page itself), so both sides drain every page.
 */
export const TIMING_RESOURCES: { key: string; raw: string; native: string; query?: string; drain?: boolean }[] = [
  // The shape page's own drains of orgs and spaces skip the counts enrichment.
  { key: 'organizations', raw: 'organizations', native: 'orgs', query: 'enrich=none' },
  { key: 'spaces', raw: 'spaces', native: 'spaces', query: 'enrich=none' },
  { key: 'apps', raw: 'apps', native: 'apps' },
  { key: 'service_instances', raw: 'service_instances', native: 'service_instances' },
  { key: 'routes', raw: 'routes', native: 'routes', drain: true },
];

export interface TimedSample {
  ms: number;
  /** responseStart - requestStart from Resource Timing; absent when the browser gave no usable entry. */
  serverMs?: number;
}

export interface TimedSide {
  ms: number;
  serverMs?: number;
}

export interface MeasuredTimingRow {
  scope: 'first_page' | 'full_drain';
  raw: TimedSide;
  native: TimedSide;
}

export interface MeasuredTimings {
  samples: number;
  resources: Record<string, MeasuredTimingRow>;
  /** Whether the response that served the page carried a CSP nonce; absent when that could not be read. */
  cspNonce?: boolean;
  fetchedAt: Date;
}

export interface ExportTimingRow {
  scope: 'first_page' | 'full_drain';
  /** `resource-timing` when server times are present on both sides; the totals are wall-clock either way. */
  method: 'resource-timing' | 'wall-clock';
  raw_ms: number;
  native_ms: number;
  raw_server_ms?: number;
  native_server_ms?: number;
}

/** Anonymous: resource and operation names are the page's own fixed vocabulary. */
export interface ExportTimings {
  samples?: number;
  csp_nonce?: boolean;
  resources?: Record<string, ExportTimingRow>;
  /** Duration of the latest run of each drain or measurement the page performed. */
  operations_ms?: Record<string, number>;
}

export const medianOf = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Server time of the request just made to `url` (absolute): the latest
 * Resource Timing entry of that name that began at or after `since`. The API
 * cannot delete one entry, so the buffer is left alone. Undefined when there
 * is no entry or it carries no timestamps (cross-origin without opt-in).
 */
export const serverMsFor = (url: string, since: number): number | undefined => {
  const entries = (performance.getEntriesByName(url, 'resource') as PerformanceResourceTiming[]).filter(
    e => e.startTime >= since
  );
  const latest = entries[entries.length - 1];
  if (!latest || !(latest.requestStart > 0) || !(latest.responseStart >= latest.requestStart)) {
    return undefined;
  }
  return latest.responseStart - latest.requestStart;
};

/** Median of the totals; the server median only when every sample had one, so it never mixes sources. */
export const summarizeSamples = (samples: TimedSample[]): TimedSide => {
  const ms = medianOf(samples.map(s => s.ms));
  const servers = samples.map(s => s.serverMs);
  return servers.every((s): s is number => s !== undefined) ? { ms, serverMs: medianOf(servers) } : { ms };
};

const round = (value: number): number => Math.round(value);

const exportRow = (row: MeasuredTimingRow): ExportTimingRow => {
  const server = row.raw.serverMs !== undefined && row.native.serverMs !== undefined;
  return {
    scope: row.scope,
    method: server ? 'resource-timing' : 'wall-clock',
    raw_ms: round(row.raw.ms),
    native_ms: round(row.native.ms),
    ...(server && {
      raw_server_ms: round(row.raw.serverMs as number),
      native_server_ms: round(row.native.serverMs as number),
    }),
  };
};

/** Undefined when nothing was measured or recorded, so the key stays out of the file. */
export const buildTimings = (
  measured: MeasuredTimings | undefined,
  operations: Record<string, number> | undefined
): ExportTimings | undefined => {
  const ops = Object.entries(operations ?? {});
  if (!measured && !ops.length) {
    return undefined;
  }
  return {
    ...(measured && {
      samples: measured.samples,
      ...(measured.cspNonce !== undefined && { csp_nonce: measured.cspNonce }),
      resources: Object.fromEntries(Object.entries(measured.resources).map(([key, row]) => [key, exportRow(row)])),
    }),
    ...(ops.length && { operations_ms: Object.fromEntries(ops.map(([name, ms]) => [name, round(ms)])) }),
  };
};

/** One flat fact per number, raw beside native per resource: the comparison rows and the sheets read this. */
export const flattenTimings = (timings: ExportTimings | undefined): Record<string, number | boolean> => {
  const flat: Record<string, number | boolean> = {};
  if (!timings) {
    return flat;
  }
  if (timings.samples !== undefined) {
    flat['timing_samples'] = timings.samples;
  }
  if (timings.csp_nonce !== undefined) {
    flat['csp_nonce'] = timings.csp_nonce;
  }
  for (const [key, row] of Object.entries(timings.resources ?? {})) {
    flat[`${key}_raw_ms`] = row.raw_ms;
    flat[`${key}_native_ms`] = row.native_ms;
    if (row.raw_server_ms !== undefined) {
      flat[`${key}_raw_server_ms`] = row.raw_server_ms;
    }
    if (row.native_server_ms !== undefined) {
      flat[`${key}_native_server_ms`] = row.native_server_ms;
    }
  }
  for (const [name, ms] of Object.entries(timings.operations_ms ?? {})) {
    flat[`operation_${name}_ms`] = ms;
  }
  return flat;
};

/** Spreadsheet rows: the resource table, then the single facts; empty when there is nothing to show. */
export const timingRows = (timings: ExportTimings | undefined): (string | number)[][] => {
  if (!timings) {
    return [];
  }
  const resources = Object.entries(timings.resources ?? {});
  const facts: [string, string | number][] = [
    ...(timings.samples !== undefined ? [['samples', timings.samples] as [string, number]] : []),
    ...(timings.csp_nonce !== undefined ? [['csp_nonce', String(timings.csp_nonce)] as [string, string]] : []),
    ...Object.entries(timings.operations_ms ?? {}).map(([name, ms]): [string, number] => [`operation_${name}_ms`, ms]),
  ];
  return [
    ...(resources.length
      ? [
          ['resource', 'scope', 'method', 'raw_ms', 'native_ms', 'raw_server_ms', 'native_server_ms'],
          ...resources.map(([key, r]): (string | number)[] => [
            key, r.scope, r.method, r.raw_ms, r.native_ms, r.raw_server_ms ?? '', r.native_server_ms ?? '',
          ]),
        ]
      : []),
    ...(resources.length && facts.length ? [[]] : []),
    ...(facts.length ? [['fact', 'value'], ...facts] : []),
  ];
};
