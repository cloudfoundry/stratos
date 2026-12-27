import { describe, expect, it } from 'vitest';
import { FakeHost, foundation, untilAborted } from '../testing/fake-host';
import type { AppCounts } from './api';
import { compareCounts, loadApps, orgsOf } from './apps';
import { HostError } from './host';
import { EVERY, SEVERITIES, type Filters } from './query';

const a = foundation('a');
const b = foundation('b');
const filters: Filters = { foundations: EVERY, orgs: EVERY, spaces: EVERY, apps: EVERY, severities: [...SEVERITIES], droplets: ['running'], vulnIds: [] };

function app(name: string, by_severity: Record<string, number>, over: Partial<AppCounts> = {}): AppCounts {
  return { app_guid: `guid-${name}`, app_name: name, org_guid: 'o1', org_name: 'org one', space_name: 'dev', by_severity, also_reported: 0, engines: ['grype'], droplets: 1, ...over };
}

const load = (answer: (id: string) => unknown, fs = [a, b], f = filters) => {
  const host = new FakeHost(call => answer(call.id));
  return { host, view: loadApps(host, fs, f, new AbortController().signal) };
};

describe('compareCounts', () => {
  it('puts the most critical first, then the most high, and so on to unknown', () => {
    const counts: Record<string, number>[] = [{ UNKNOWN: 9 }, { HIGH: 50 }, { CRITICAL: 1 }, { HIGH: 50, MEDIUM: 1 }, { CRITICAL: 1, HIGH: 1 }, { CRITICAL: 2 }];
    expect([...counts].sort(compareCounts)).toEqual([
      { CRITICAL: 2 }, { CRITICAL: 1, HIGH: 1 }, { CRITICAL: 1 }, { HIGH: 50, MEDIUM: 1 }, { HIGH: 50 }, { UNKNOWN: 9 },
    ]);
  });
});

describe('loadApps', () => {
  it('asks each CF once with its query, and lists the apps of all, most critical first', async () => {
    const twin = { ...a, id: 'a2' };
    const { host, view } = load(id => ({ apps: id === 'a' ? [app('x', { CRITICAL: 1 }), app('y', { HIGH: 9 })] : [app('z', { CRITICAL: 3 })] }), [a, twin, b]);

    expect((await view).apps.map(x => [x.foundation, x.app_name])).toEqual([['b', 'z'], ['a', 'x'], ['a', 'y']]);
    expect(host.calls.map(c => [c.id, c.method, c.path])).toEqual([['a', 'POST', '/v1/apps'], ['b', 'POST', '/v1/apps']]);
    expect(host.calls[0].body).toEqual({ cf: a.apiUrl, scope: 'visible', droplets: ['running'] });
  });

  it('orders apps with the same counts by name, then by CF and GUID', async () => {
    const { view } = load(id => ({ apps: [app('same', { HIGH: 1 }, { app_guid: '2' }), app('same', { HIGH: 1 }, { app_guid: '1' }), app(`app ${id}`, { HIGH: 1 })] }));
    expect((await view).apps.map(x => [x.app_name, x.foundation, x.app_guid])).toEqual([
      ['app a', 'a', 'guid-app a'], ['app b', 'b', 'guid-app b'], ['same', 'a', '1'], ['same', 'a', '2'], ['same', 'b', '1'], ['same', 'b', '2'],
    ]);
  });

  it('tells a scanner without the call from one that failed', async () => {
    const { view } = load(id => {
      throw id === 'a' ? new HostError(404, null, '404 page not found', false) : new HostError(404, 'not_served', 'no registered scanner serves this Cloud Foundry');
    });
    const { apps, tooOld, incomplete } = await view;
    expect(apps).toEqual([]);
    expect(tooOld).toEqual([a]);
    expect(incomplete.map(o => o.foundation)).toEqual([b]);
  });

  it('counts an answer without a list as failed, not as no apps', async () => {
    const { apps, incomplete } = await load(id => (id === 'a' ? {} : { apps: [] })).view;
    expect(apps).toEqual([]);
    expect(incomplete.map(o => o.foundation.id)).toEqual(['a']);
  });

  it('rejects when it is given up', async () => {
    const stop = new AbortController();
    const view = loadApps(new FakeHost(call => untilAborted(call.signal)), [a], filters, stop.signal);
    stop.abort();
    await expect(view).rejects.toThrow();
  });
});

describe('orgsOf', () => {
  it('adds up the apps of an org, and keeps orgs of one name or GUID on two CFs apart', async () => {
    const { apps } = await load(id => ({
      apps: id === 'a'
        ? [app('x', { CRITICAL: 1, HIGH: 2 }, { droplets: 2 }), app('y', { CRITICAL: 1 }), app('z', { CRITICAL: 1 }, { org_guid: 'o2' })]
        : [app('w', { CRITICAL: 3 })],
    })).view;
    expect(orgsOf(apps).map(o => [o.foundation, o.org_guid, o.org_name, o.by_severity, o.apps])).toEqual([
      ['b', 'o1', 'org one', { CRITICAL: 3 }, 1],
      ['a', 'o1', 'org one', { CRITICAL: 2, HIGH: 2 }, 2],
      ['a', 'o2', 'org one', { CRITICAL: 1 }, 1],
    ]);
  });

  it('leaves the counts of the apps as they were', async () => {
    const { apps } = await load(() => ({ apps: [app('x', { HIGH: 1 }), app('y', { HIGH: 1 })] }), [a]).view;
    orgsOf(apps);
    expect(apps.map(x => x.by_severity)).toEqual([{ HIGH: 1 }, { HIGH: 1 }]);
  });
});
