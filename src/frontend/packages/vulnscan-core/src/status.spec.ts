import { describe, expect, it } from 'vitest';
import { FakeHost, foundation } from '../testing/fake-host';
import { HostError } from './host';
import { loadStatus } from './status';

const a = foundation('a');
const b = foundation('b');
const status = { cfs: [], dbs: [], engines: [], primary_engine: 'trivy' };
const coverage = { scope: 'foundation', apps: 3 };
const answer = (path: string) => (path.startsWith('/v1/status') ? status : coverage);

describe('loadStatus', () => {
  it('asks each CF once for its scanner and for the coverage of the whole CF', async () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    const host = new FakeHost(call => answer(call.path));
    const all = await loadStatus(host, [a, aTwin], new AbortController().signal);

    const cf = encodeURIComponent(a.apiUrl);
    expect(host.calls.map(c => [c.id, c.method, c.path])).toEqual([
      ['a', 'GET', `/v1/status?cf=${cf}`],
      ['a', 'GET', `/v1/cfs/${cf}/coverage?scope=foundation`],
    ]);
    expect(all).toEqual([{ foundation: a, status: { foundation: a, ok: true, value: status }, coverage: { foundation: a, ok: true, value: coverage } }]);
  });

  it('keeps the one answer when the other fails', async () => {
    const host = new FakeHost(call => {
      if (call.id === 'b' && call.path.includes('coverage')) {
        throw new HostError(429, null, 'too many');
      }
      return answer(call.path);
    });
    const all = await loadStatus(host, [a, b], new AbortController().signal);

    expect(all.map(s => [s.foundation.id, s.status.ok, s.coverage.ok])).toEqual([['a', true, true], ['b', true, false]]);
    expect(all[1].coverage).toMatchObject({ coverage: 'rate_limited' });
  });

  it.each([null, {}, { ...status, dbs: null }])('takes the answer %j as unread', async bad => {
    const host = new FakeHost(call => (call.path.startsWith('/v1/status') ? bad : null));
    const [s] = await loadStatus(host, [a], new AbortController().signal);

    expect(s.status).toMatchObject({ ok: false, coverage: 'unread' });
    expect(s.coverage).toMatchObject({ ok: false, coverage: 'unread' });
  });
});
