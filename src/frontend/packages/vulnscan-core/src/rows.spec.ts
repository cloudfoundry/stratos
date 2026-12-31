import { describe, expect, it } from 'vitest';
import { FakeHost, foundation, pagedFindings, untilAborted } from '../testing/fake-host';
import type { QueryBody, Row } from './api';
import { HostError } from './host';
import { EVERY, SEVERITIES, type Filters } from './query';
import { compareRows, PAGE_SIZE, RowMerger, type MergedPage } from './rows';

const a = foundation('a');
const b = foundation('b');

const anyFilters: Filters = { foundations: EVERY, orgs: EVERY, spaces: EVERY, apps: EVERY, severities: [...SEVERITIES], droplets: ['running'], vulnIds: [] };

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
    expect(page.incomplete).toEqual([{ foundation: a, ok: false, coverage: 'unread', message: 'scanner did not answer', partial: true }]);
    expect(host.calls.filter(c => c.id === 'a')).toHaveLength(3);
  });

  it.each([
    ['unreachable when it gave no row', [new HostError(502, 'unreachable', 'down')], 'unreachable', 'down', false],
    ['refused, also when it gave rows before', [rows(1), new HostError(401, 'refused', 'expired'), rows(2)], 'refused', 'expired', true],
  ])('marks a foundation that fails as %s', async (_name, pages, coverage, message, partial) => {
    const page = await drain(new RowMerger(new FakeHost(pagedFindings({ a: pages })), [a], anyFilters));
    expect(page.incomplete).toEqual([{ foundation: a, ok: false, coverage, message, ...(partial && { partial }) }]);
  });

  it('adds up the totals the foundations give on their latest page', async () => {
    const totals: Record<string, number[]> = { a: [4, 3], b: [2] };
    const paged = pagedFindings({ a: [rows(1, 2), rows(3)], b: [rows(0, 4)] });
    const host = new FakeHost(call => ({ ...paged(call), total: totals[call.id][(call.body as QueryBody).cursor ? 1 : 0] }));
    const merger = new RowMerger(host, [a, b], anyFilters);

    expect(await merger.more(signal())).toMatchObject({ total: 6, done: false });
    // A scan published meanwhile left CF a with a row less.
    expect(await merger.more(signal())).toMatchObject({ total: 5, done: true });
  });

  it('counts only the rows a foundation gave once it has failed', async () => {
    const host = new FakeHost(pagedFindings({ a: [rows(1, 2), new HostError(502, 'unreachable', 'down'), rows(5)], b: [rows(0)] }));
    const merger = new RowMerger(host, [a, b], anyFilters);

    expect((await merger.more(signal())).total).toBe(4);
    const page = await merger.more(signal());
    expect(page).toMatchObject({ total: 3, done: true });
    expect(page.rows).toHaveLength(3);
  });

  it.each([
    ['an empty page with a cursor', (): unknown => ({ rows: [], next: 'p1', scope: 'visible', total: 5 })],
    ['a page with its own cursor again', (cursor: string): unknown => ({ rows: rows(7), next: cursor, scope: 'visible', total: 5 })],
  ])('ends the read of a foundation that answers %s, and marks it incomplete', async (_name, second) => {
    const paged = pagedFindings({ a: [rows(1, 3), []], b: [rows(2), rows(4)] });
    const host = new FakeHost(call => {
      const { cursor } = call.body as QueryBody;
      return call.id === 'a' && cursor ? second(cursor) : paged(call);
    });
    const page = await drain(new RowMerger(host, [a, b], anyFilters));

    expect(keys(page)).toEqual(['01', '02', '03', '04']);
    expect(page.done).toBe(true);
    expect(page.incomplete).toMatchObject([{ foundation: a, ok: false, coverage: 'unread' }]);
    expect(host.calls.filter(c => c.id === 'a')).toHaveLength(2);
  });

  it('ends the read of a foundation whose cursors go round, and marks it incomplete', async () => {
    const pages: Record<string, unknown> = {
      '': { rows: rows(1), next: 'p1' },
      p1: { rows: rows(2), next: 'p2' },
      p2: { rows: rows(3), next: 'p1' },
    };
    const host = new FakeHost(call => {
      if (host.calls.length > 9) {
        throw new Error('asked without end');
      }
      return { ...(pages[(call.body as QueryBody).cursor ?? ''] as object), scope: 'visible', total: 9 };
    });
    const page = await new RowMerger(host, [a], anyFilters).read(Infinity, signal());

    expect(keys(page)).toEqual(['01', '02']);
    expect(page.incomplete).toMatchObject([{ foundation: a, ok: false, coverage: 'unread' }]);
    expect(host.calls).toHaveLength(3);
  });

  it.each([
    ['null rows', { rows: null, next: '', scope: 'visible', total: 0 }],
    ['no rows', { next: '', scope: 'visible', total: 0 }],
    ['nothing at all', null],
    ['no total', { rows: rows(2), next: '', scope: 'visible' }],
    ['a total that is not a number', { rows: rows(2), next: '', scope: 'visible', total: null }],
  ])('marks a foundation that answers with %s as incomplete', async (_name, answer) => {
    const paged = pagedFindings({ b: [rows(1)] });
    const host = new FakeHost(call => (call.id === 'a' ? answer : paged(call)));
    const page = await drain(new RowMerger(host, [a, b], anyFilters));

    expect(keys(page)).toEqual(['01']);
    expect(page).toMatchObject({ done: true, total: 1 });
    expect(page.incomplete).toMatchObject([{ foundation: a, ok: false, coverage: 'unread' }]);
  });

  describe('read', () => {
    /** `n` rows from number `from` on, in scanner order. */
    const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => row(String(from + i).padStart(6, '0')));
    const cursors = (host: FakeHost, id: string) => host.calls.filter(c => c.id === id).map(c => (c.body as QueryBody).cursor);

    it('reads every row when there are no more than the list size', async () => {
      const host = new FakeHost(pagedFindings({ a: [many(PAGE_SIZE), many(PAGE_SIZE, PAGE_SIZE), many(1, 2 * PAGE_SIZE)], b: [many(2, 9000)] }));
      const page = await new RowMerger(host, [a, b], anyFilters).read(2 * PAGE_SIZE + 3, signal());

      expect(page).toMatchObject({ done: true, total: 2 * PAGE_SIZE + 3 });
      expect(page.rows).toHaveLength(2 * PAGE_SIZE + 3);
      expect(cursors(host, 'a')).toEqual([undefined, 'p1', 'p2']);
      expect(host.calls.every(c => (c.body as QueryBody).limit === PAGE_SIZE)).toBe(true);
    });

    it('reads only the first page of each foundation when there are more', async () => {
      const host = new FakeHost(pagedFindings({ a: [many(PAGE_SIZE), many(PAGE_SIZE, PAGE_SIZE)], b: [many(2, 9000)] }));
      const merger = new RowMerger(host, [a, b], anyFilters);
      const page = await merger.read(2 * PAGE_SIZE + 1, signal());

      expect(page).toMatchObject({ done: false, total: 2 * PAGE_SIZE + 2 });
      expect(page.rows.length).toBeGreaterThanOrEqual(PAGE_SIZE);
      expect(host.calls).toHaveLength(2);

      // And goes on from there when it may read them all.
      expect((await merger.read(Infinity, signal())).rows).toHaveLength(2 * PAGE_SIZE + 2);
      expect(cursors(host, 'a')).toEqual([undefined, 'p1']);
      expect(cursors(host, 'b')).toEqual([undefined]);
    });

    it('asks the foundations side by side, each a page at a time', async () => {
      // As real rows: all of a's sort before b's.
      const paged = pagedFindings({ a: [rows(1), rows(2), rows(3)], b: [rows(11), rows(12)] });
      const open: Record<string, number> = { a: 0, b: 0 };
      const host = new FakeHost(async call => {
        expect(++open[call.id]).toBe(1);
        await Promise.resolve();
        open[call.id]--;
        return paged(call);
      });
      const page = await new RowMerger(host, [a, b], anyFilters).read(5, signal());

      expect(keys(page)).toEqual(['01', '02', '03', '11', '12']);
      expect(host.calls.map(c => c.id)).toEqual(['a', 'b', 'a', 'b', 'a']);
    });

    // As real rows again: while a is read, the others' rows wait in the buffers.
    it('keeps the rows of a foundation that fails while others are read beside it', async () => {
      const host = new FakeHost(pagedFindings({
        a: [rows(1), rows(2), rows(3)],
        b: [rows(11, 12), new HostError(502, 'unreachable', 'down'), rows(13)],
        c: [rows(21), rows(22), rows(23)],
      }));
      const page = await new RowMerger(host, [a, b, foundation('c')], anyFilters).read(100, signal());

      expect(keys(page)).toEqual(['01', '02', '03', '11', '12', '21', '22', '23']);
      expect(page).toMatchObject({ done: true, total: 8 });
      expect(page.incomplete).toEqual([{ foundation: b, ok: false, coverage: 'unread', message: 'down', partial: true }]);
      expect(host.calls.map(c => c.id)).toEqual(['a', 'b', 'c', 'a', 'b', 'c', 'a', 'c']);
    });

    it('asks every foundation for the same pages again after an abort, and lists each row once', async () => {
      const paged = pagedFindings({ a: [rows(1), rows(2), rows(3)], b: [rows(11), rows(12), rows(13)] });
      const controller = new AbortController();
      const host = new FakeHost(call => {
        if (call.id === 'b' && (call.body as QueryBody).cursor === 'p1' && !controller.signal.aborted) {
          // a has answered its second page by now; b never does.
          const never = untilAborted(call.signal);
          setTimeout(() => controller.abort());
          return never;
        }
        return paged(call);
      });
      const merger = new RowMerger(host, [a, b], anyFilters);

      await expect(merger.read(100, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      const page = await merger.read(100, signal());

      expect(keys(page)).toEqual(['01', '02', '03', '11', '12', '13']);
      expect(page).toMatchObject({ done: true, incomplete: [] });
      expect(cursors(host, 'a')).toEqual([undefined, 'p1', 'p1', 'p2']);
      expect(cursors(host, 'b')).toEqual([undefined, 'p1', 'p1', 'p2']);
    });

    it('keeps the rows read ahead when the total grows past the list size, and goes on from them', async () => {
      const inA = many(1500);
      const inB = many(900, 5000);
      const paged = pagedFindings({
        a: [0, 300, 600, 900, 1200].map(i => inA.slice(i, i + 300)),
        b: [0, 300, 600].map(i => inB.slice(i, i + 300)),
      });
      const host = new FakeHost(call => {
        const page = paged(call);
        return call.id === 'b' && (call.body as QueryBody).cursor === 'p1' ? { ...page, total: 9000 } : page;
      });
      const merger = new RowMerger(host, [a, b], anyFilters);
      const first = await merger.read(3000, signal());

      // Only a is asked on, for the first rows; b has rows waiting.
      expect(first).toMatchObject({ done: false, total: 10_500 });
      expect(keys(first)).toEqual(inA.slice(0, 1200).map(r => r.app_guid));
      expect(host.calls.map(c => c.id)).toEqual(['a', 'b', 'a', 'b', 'a', 'a']);

      const page = await merger.read(Infinity, signal());
      expect(keys(page)).toEqual([...inA, ...inB].map(r => r.app_guid));
      expect(page).toMatchObject({ done: true, total: 2400 });
      expect(cursors(host, 'a')).toEqual([undefined, 'p1', 'p2', 'p3', 'p4']);
      expect(cursors(host, 'b')).toEqual([undefined, 'p1', 'p2']);
    });

    it('asks no more than the first rows need when there are more than the list size', async () => {
      const host = new FakeHost(pagedFindings({ a: [many(600), many(600, 600)], b: [many(600, 5000), many(600, 6000)] }));
      const page = await new RowMerger(host, [a, b], anyFilters).read(10, signal());

      expect(page.rows.length).toBeGreaterThanOrEqual(PAGE_SIZE);
      expect(host.calls.map(c => c.id)).toEqual(['a', 'b', 'a']);
    });

    it('stops once the total has grown past the list size', async () => {
      const paged = pagedFindings({ a: [many(PAGE_SIZE), many(PAGE_SIZE, PAGE_SIZE), many(PAGE_SIZE, 2 * PAGE_SIZE)] });
      const host = new FakeHost(call => ({ ...paged(call), total: (call.body as QueryBody).cursor ? 5000 : 3000 }));
      const page = await new RowMerger(host, [a], anyFilters).read(4000, signal());

      expect(page).toMatchObject({ done: false, total: 5000 });
      expect(host.calls).toHaveLength(2);
    });

    it('gives the first rows also when the scanner answers short pages', async () => {
      const host = new FakeHost(pagedFindings({ a: [many(600), many(600, 600), many(600, 1200)] }));
      const page = await new RowMerger(host, [a], anyFilters).read(1000, signal());

      expect(page.rows).toHaveLength(1200);
      expect(host.calls).toHaveLength(2);
    });

    it('stops asking when it is aborted, and can go on later', async () => {
      const paged = pagedFindings({ a: [rows(1), rows(2), rows(3)] });
      const controller = new AbortController();
      const host = new FakeHost(call => {
        if ((call.body as QueryBody).cursor === 'p1') {
          controller.abort();
        }
        return paged(call);
      });
      const merger = new RowMerger(host, [a], anyFilters);

      await expect(merger.read(10, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(host.calls).toHaveLength(2);
      expect(keys(await merger.read(10, signal()))).toEqual(['01', '02', '03']);
    });
  });

  // The groups of droplets asked for can hold others of the same app.
  describe('of some droplets only', () => {
    const of = (droplet_guid: string, n: number) => Array.from({ length: n }, (_, i) => row('app', { droplet_guid, vuln_id: `CVE-${i}` }));
    const only = { droplets: ['d5', 'd3'], total: 4 };

    it('keeps their rows, and asks no more after the last of them', async () => {
      const host = new FakeHost(pagedFindings({ a: [of('d1', 2), [...of('d2', 1), ...of('d3', 2)], [...of('d4', 3), ...of('d5', 2)], of('d6', 1), of('d7', 1)] }));
      const page = await drain(new RowMerger(host, [a], anyFilters, compareRows, only));
      expect(page.rows.map(r => r.droplet_guid)).toEqual(['d3', 'd3', 'd5', 'd5']);
      expect([page.total, page.done, page.incomplete, host.calls.length]).toEqual([4, true, [], 4]);
    });

    it('counts theirs, not all that the scanner has', async () => {
      const merger = new RowMerger(new FakeHost(pagedFindings({ a: [of('d1', 5), of('d3', 1), of('d5', 1)] })), [a], anyFilters, compareRows, only);
      expect((await merger.more(signal())).total).toBe(4);
      expect((await drain(merger)).total).toBe(2);
    });
  });

  it('one foundation alone pages through to done', async () => {
    const host = new FakeHost(pagedFindings({ a: [rows(1, 2), rows(3)], b: [rows(0)] }));
    const merger = new RowMerger(host, [a, b], { ...anyFilters, foundations: { but: false, values: ['a'] } });

    const first = await merger.more(signal());
    expect(keys(first)).toEqual(['01', '02']);
    expect(first.done).toBe(false);

    const second = await merger.more(signal());
    expect(keys(second)).toEqual(['01', '02', '03']);
    expect(second).toMatchObject({ done: true, incomplete: [] });

    const again = await merger.more(signal());
    expect(again).toEqual(second);
    expect(host.calls.map(c => [c.id, c.method, c.path, c.body as QueryBody])).toEqual([
      ['a', 'POST', '/v1/findings', { cf: a.apiUrl, scope: 'visible', droplets: ['running'], limit: PAGE_SIZE }],
      ['a', 'POST', '/v1/findings', { cf: a.apiUrl, scope: 'visible', droplets: ['running'], limit: PAGE_SIZE, cursor: 'p1' }],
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
