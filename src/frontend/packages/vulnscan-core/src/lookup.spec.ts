import { describe, expect, it } from 'vitest';
import type { CoverageReport, QueryBody } from './api';
import { FakeHost, foundation } from '../testing/fake-host';
import { MAX_IDS, loadSummaries, readVulnId, readVulnIds, uncheckedApps } from './lookup';
import { DROPLET_GROUPS, EVERY, SEVERITIES, type Filters } from './query';
import { HostError } from './host';

describe('readVulnId', () => {
  it.each([
    ['CVE-2024-1234', 'CVE-2024-1234'],
    ['  cve-2024-1234567 ', 'CVE-2024-1234567'],
    // The scanner compares exactly, and has these groups in lower case.
    ['GHSA-9qr9-h5gf-34mp', 'GHSA-9qr9-h5gf-34mp'],
    ['ghsa-9QR9-H5GF-34MP', 'GHSA-9qr9-h5gf-34mp'],
    ['go-2022-0969', 'GO-2022-0969'],
  ])('reads %s as %s', (text, id) => {
    expect(readVulnId(text)).toBe(id);
  });

  it.each(['', 'log4j', 'CVE-2024-123', 'CVE-24-1234', 'CVE-2024-1234 CVE-2024-1235', 'GHSA-9qr9-h5gf', 'GHSA-aaaa-bbbb-cccc', 'GO-2022', 'RHSA-2024:1234'])('rejects %j', text => {
    expect(readVulnId(text)).toBeNull();
  });
});

describe('readVulnIds', () => {
  it.each<[string, string[], string[]]>([
    ['cve-2021-44228, CVE-2022-3602\nlog4j CVE-2021-44228', ['CVE-2021-44228', 'CVE-2022-3602'], ['log4j']],
    ['CVE-2022-3602;go-2022-0969\t ghsa-9QR9-H5GF-34MP\r\n', ['CVE-2022-3602', 'GO-2022-0969', 'GHSA-9qr9-h5gf-34mp'], []],
    // As typed: another case is another text.
    ['log4j, Foo log4j foo', [], ['log4j', 'Foo', 'foo']],
    ['', [], []],
    [' ,;\n', [], []],
  ])('reads %j', (text, ids, wrong) => {
    expect(readVulnIds(text)).toEqual({ ids, wrong });
  });

  it('gives every ID, more than one question takes too', () => {
    const ids = Array.from({ length: MAX_IDS + 1 }, (_, i) => `CVE-2021-${1000 + i}`);
    expect(readVulnIds(ids.join(' ')).ids).toEqual(ids);
  });
});

describe('loadSummaries', () => {
  const filters: Filters = { foundations: EVERY, orgs: EVERY, spaces: EVERY, apps: EVERY, severities: [...SEVERITIES], droplets: [DROPLET_GROUPS[0]], vulnIds: [] };
  const ids = ['CVE-2021-1001', 'CVE-2021-1002', 'CVE-2021-1003', 'CVE-2021-1004', 'CVE-2021-1005', 'CVE-2021-1006'];
  const summary = (apps: number) => ({ affected_apps: apps, affected_droplets: { running: apps, deployable: 0, failed: 0 }, also_reported: 0, by_severity: {} });
  const idOf = (body: unknown) => (body as QueryBody).vuln_ids!.join();

  it('asks for each ID alone, at most four at once of one CF, and keeps their order', async () => {
    const open = { a: 0, b: 0 };
    let most = 0;
    const host = new FakeHost(async ({ id, body }) => {
      most = Math.max(most, ++open[id as 'a' | 'b']);
      // The first ones take the longest.
      await new Promise(done => setTimeout(done, 5 * (ids.length - ids.indexOf(idOf(body)))));
      open[id as 'a' | 'b']--;
      return summary(ids.indexOf(idOf(body)));
    });
    const summaries = await loadSummaries(host, [foundation('a'), foundation('b')], filters, ids, new AbortController().signal);
    expect(most).toBe(4);
    expect(host.calls.filter(c => c.id === 'a').map(c => idOf(c.body))).toEqual(ids);
    expect(summaries.map(s => s.affectedApps)).toEqual([0, 2, 4, 6, 8, 10]);
  });

  it('keeps the answers for the others when one ID fails on one CF', async () => {
    const host = new FakeHost(({ id, body }) => {
      if (id === 'b' && idOf(body) === ids[1]) {
        throw new HostError(502, 'unreachable', 'no');
      }
      return summary(1);
    });
    const summaries = await loadSummaries(host, [foundation('a'), foundation('b')], filters, ids.slice(0, 3), new AbortController().signal);
    expect(summaries.map(s => [s.affectedApps, s.incomplete.map(o => o.foundation.id)])).toEqual([[2, []], [1, ['b']], [2, []]]);
  });

  it('asks for no more once it is given up', async () => {
    const given = new AbortController();
    const host = new FakeHost(() => { given.abort(); return summary(1); });
    await expect(loadSummaries(host, [foundation('a')], filters, ids, given.signal)).rejects.toThrow();
    expect(host.calls).toHaveLength(4);
  });
});

describe('uncheckedApps', () => {
  const of = (app_states: Record<string, number>) => uncheckedApps({ app_states } as CoverageReport);

  it('counts the apps with a droplet that has no result', () => {
    expect(of({ scanned: 10, stale: 5, no_droplet: 7, failed: 1, pending: 2, unscanned: 4, unsupported: 8 })).toBe(15);
  });

  it('counts a state it does not know as not checked', () => {
    expect(of({ scanned: 10, paused: 3 })).toBe(3);
  });
});
