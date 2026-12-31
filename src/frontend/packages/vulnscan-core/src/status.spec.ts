import { describe, expect, it } from 'vitest';
import { FakeHost, foundation } from '../testing/fake-host';
import { HostError } from './host';
import { loadBuildpacks, loadStatus } from './status';

const a = foundation('a');
const b = foundation('b');
const status = { cfs: [], dbs: [], engines: [], primary_engine: 'trivy' };
const coverage = { scope: 'foundation', apps: 3 };
const buildpacks = { buildpacks: [{ name: 'go' }, { name: 'go' }, { name: 'ruby' }], scope: 'visible' };
const summary = { affected_apps: 2, by_severity: {}, affected_droplets: { running: 4, deployable: 9, failed: 0 } };
function answer(path: string): unknown {
  if (path.startsWith('/v1/status')) {
    return status;
  }
  return path === '/v1/buildpacks' ? buildpacks : path === '/v1/summary' ? summary : coverage;
}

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
    expect(all).toEqual([{
      foundation: a,
      status: { foundation: a, ok: true, value: status },
      coverage: { foundation: a, ok: true, value: coverage },
    }]);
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

describe('loadBuildpacks', () => {
  it('asks each CF once and counts the names, not the versions and stacks', async () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    const host = new FakeHost(call => answer(call.path));
    const all = await loadBuildpacks(host, [a, aTwin], new AbortController().signal);

    const body = { cf: a.apiUrl, scope: 'visible', droplets: ['running'] };
    expect(host.calls.map(c => [c.id, c.method, c.path, c.body])).toEqual([
      ['a', 'POST', '/v1/buildpacks', body],
      ['a', 'POST', '/v1/summary', body],
    ]);
    expect(all).toEqual([{ foundation: a, ok: true, value: { names: 2, droplets: 4 } }]);
  });

  it.each(['/v1/buildpacks', '/v1/summary'])('has no count when %s fails', async failing => {
    const host = new FakeHost(call => {
      if (call.path === failing) {
        throw new HostError(429, null, 'too many');
      }
      return answer(call.path);
    });
    const [s] = await loadBuildpacks(host, [a], new AbortController().signal);

    expect(s).toMatchObject({ ok: false, coverage: 'rate_limited' });
  });

  it.each([null, {}])('takes the answer %j as unread', async bad => {
    const [s] = await loadBuildpacks(new FakeHost(() => bad), [a], new AbortController().signal);

    expect(s).toMatchObject({ ok: false, coverage: 'unread' });
  });
});
