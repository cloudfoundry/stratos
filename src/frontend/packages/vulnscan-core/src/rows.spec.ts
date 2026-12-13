import { describe, expect, it } from 'vitest';
import { FakeHost, foundation, pagedFindings, untilAborted } from '../testing/fake-host';
import type { QueryBody, Row } from './api';
import { HostError } from './host';
import type { Filters } from './query';
import { compareRows, PAGE_SIZE, ROW_CAP, RowMerger, type MergedPage } from './rows';

const a = foundation('a');
const b = foundation('b');

const anyFilters: Filters = { foundations: [], orgs: [], spaces: [], apps: [], severities: [], droplets: 'running', vulnIds: [] };

/** A row whose sort key is its app GUID; every other key field is equal. */
function row(app: string, over: Partial<Row> = {}): Row {
  return {
    app_guid: app,
    app_name: `name-${app}`,
    cf: 'https://api.shared.example.com',
    droplet_guid: 'droplet',
    engines: ['grype'],
    fixed: '',
    headline: true,
    installed: '1.0',
    link: '',
    locations: null,
    org_name: 'org',
    owner: 'app',
    package: 'pkg',
    severity: 'HIGH',
    severity_source: '',
    space_name: 'space',
    vuln_id: 'CVE-2026-0001',
    ...over,
  };
}

/** Rows for the given numbers, as two-digit app GUIDs. */
const rows = (...ns: number[]) => ns.map(n => row(String(n).padStart(2, '0')));

const keys = (page: MergedPage) => page.rows.map(r => r.app_guid);

const signal = () => new AbortController().signal;

async function drain(merger: RowMerger): Promise<MergedPage> {
  let page = await merger.more(signal());
  for (let i = 0; i < 50 && !page.done; i++) {
    page = await merger.more(signal());
  }
  return page;
}

describe('compareRows', () => {
  it('orders by cf, app, droplet and vulnerability, as the scanner does', () => {
    const base = row('app');
    expect(compareRows(base, { ...base })).toBe(0);
    expect(compareRows(base, { ...base, cf: 'https://api.z.example.com', app_guid: 'a' })).toBeLessThan(0);
    expect(compareRows(base, { ...base, app_guid: 'apq', droplet_guid: 'a' })).toBeLessThan(0);
    expect(compareRows(base, { ...base, droplet_guid: 'dz', vuln_id: 'A' })).toBeLessThan(0);
    expect(compareRows(base, { ...base, vuln_id: 'CVE-2026-0002', package: 'a' })).toBeLessThan(0);
    expect(compareRows({ ...base, vuln_id: 'CVE-2026-0002' }, base)).toBeGreaterThan(0);
    // Byte order, as the database compares, not the locale's.
    expect(compareRows({ ...base, app_guid: 'B' }, { ...base, app_guid: 'a' })).toBeLessThan(0);
  });
});

describe('RowMerger', () => {
  it('merges two foundations in scanner order across page joins', async () => {
    const host = new FakeHost(
      pagedFindings({
        a: [rows(1, 3, 5), rows(7, 9, 11), rows(13)],
        b: [rows(2, 4, 6), rows(8, 10, 12)],
      }),
    );
    const page = await drain(new RowMerger(host, [a, b], anyFilters));

    expect(keys(page)).toEqual(rows(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13).map(r => r.app_guid));
    expect(page.rows.map(r => r.foundation)).toEqual(['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a']);
    expect(page.done).toBe(true);
    expect(page.capped).toBe(false);
    expect(page.incomplete).toEqual([]);
  });

  it("never emits a row before a slower foundation's next page is known", async () => {
    const host = new FakeHost(
      pagedFindings({
        a: [rows(1, 2, 5)],
        b: [rows(0), rows(3, 4)],
      }),
    );
    const merger = new RowMerger(host, [a, b], anyFilters);

    const first = await merger.more(signal());
    // b's next page may hold rows that sort before a's, so none of a's
    // rows can be shown yet.
    expect(keys(first)).toEqual(['00']);
    expect(first.done).toBe(false);
    expect(host.calls.map(c => c.id)).toEqual(['a', 'b']);

    const second = await merger.more(signal());
    expect(host.calls.map(c => c.id)).toEqual(['a', 'b', 'b']);
    expect(keys(second)).toEqual(['00', '01', '02', '03', '04', '05']);
    expect(second.done).toBe(true);
  });

  it('a foundation failing on its third page keeps its earlier rows and marks it incomplete', async () => {
    const host = new FakeHost(
      pagedFindings({
        a: [rows(1, 2, 3), rows(7, 8, 9), new HostError(502, 'unreachable', 'scanner did not answer')],
        b: [rows(4, 5, 6), rows(10, 11, 12)],
      }),
    );
    const page = await drain(new RowMerger(host, [a, b], anyFilters));

    expect(keys(page)).toEqual(rows(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12).map(r => r.app_guid));
    expect(page.done).toBe(true);
    expect(page.incomplete).toEqual([{ foundation: a, ok: false, coverage: 'unreachable', message: 'scanner did not answer' }]);
    expect(host.calls.filter(c => c.id === 'a')).toHaveLength(3);
  });

  it('stops at the cap with capped true', async () => {
    const pages = Array.from({ length: ROW_CAP / PAGE_SIZE + 1 }, (_, p) =>
      Array.from({ length: PAGE_SIZE }, (_, i) => row(String(p * PAGE_SIZE + i).padStart(5, '0'))),
    );
    const host = new FakeHost(pagedFindings({ a: pages }));
    const page = await drain(new RowMerger(host, [a], anyFilters));

    expect(page.rows).toHaveLength(ROW_CAP);
    expect(page.rows[ROW_CAP - 1].app_guid).toBe(String(ROW_CAP - 1).padStart(5, '0'));
    expect(page.capped).toBe(true);
    expect(page.done).toBe(true);
    expect(host.calls).toHaveLength(ROW_CAP / PAGE_SIZE);
  });

  it('one foundation alone pages through to done', async () => {
    const host = new FakeHost(pagedFindings({ a: [rows(1, 2), rows(3)], b: [rows(0)] }));
    const merger = new RowMerger(host, [a, b], { ...anyFilters, foundations: ['a'] });

    const first = await merger.more(signal());
    expect(keys(first)).toEqual(['01', '02']);
    expect(first.done).toBe(false);

    const second = await merger.more(signal());
    expect(keys(second)).toEqual(['01', '02', '03']);
    expect(second).toMatchObject({ done: true, capped: false, incomplete: [] });

    const again = await merger.more(signal());
    expect(again).toEqual(second);
    expect(host.calls.map(c => [c.id, c.method, c.path, c.body as QueryBody])).toEqual([
      ['a', 'POST', '/v1/findings', { cf: a.apiUrl, scope: 'visible', droplets: 'running', limit: PAGE_SIZE }],
      ['a', 'POST', '/v1/findings', { cf: a.apiUrl, scope: 'visible', droplets: 'running', limit: PAGE_SIZE, cursor: 'p1' }],
    ]);
  });

  it('two endpoints at one CF list each row once', async () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    const host = new FakeHost(pagedFindings({ a: [rows(1, 2)], a2: [rows(1, 2)] }));
    const page = await drain(new RowMerger(host, [a, aTwin], anyFilters));

    expect(keys(page)).toEqual(['01', '02']);
    expect(page.rows.map(r => r.foundation)).toEqual(['a', 'a']);
    expect(host.calls.map(c => c.id)).toEqual(['a']);
  });

  it('aborting rejects with an AbortError', async () => {
    const host = new FakeHost(call => untilAborted(call.signal));
    const controller = new AbortController();
    const loading = new RowMerger(host, [a, b], anyFilters).more(controller.signal);
    controller.abort();

    await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    expect(host.calls).toHaveLength(2);
    expect(host.calls.every(call => call.signal.aborted)).toBe(true);
  });
});
