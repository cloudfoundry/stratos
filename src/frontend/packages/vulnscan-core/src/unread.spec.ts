import { describe, expect, it } from 'vitest';
import { FakeHost, foundation } from '../testing/fake-host';
import { HostError } from './host';
import { loadUnread } from './unread';

const a = foundation('a');
const b = foundation('b');
const droplet = {
  app_guid: 'g', app_name: 'shop', org_guid: 'o', org_name: 'sales', space_guid: 's', space_name: 'prod', droplet_guid: 'd',
  programs_total: 1, programs: [{ name: 'node', file: 'app/bin/node', owner: 'app', reason: 'no version found' }],
};
const load = (give: (id: string) => unknown, fs = [a, b]) => {
  const host = new FakeHost(call => give(call.id));
  return { host, view: loadUnread(host, fs, new AbortController().signal) };
};

describe('loadUnread', () => {
  it('asks each CF once', async () => {
    const { host, view } = load(() => ({ cf: '', total: 1, droplets: [droplet] }), [a, { ...a, id: 'a2' }, b]);
    expect((await view).outcomes.map(o => o.ok && o.value.droplets)).toEqual([[droplet], [droplet]]);
    expect(host.calls.map(c => [c.id, c.method, c.path])).toEqual([a, b].map(f => [f.id, 'GET', `/v1/cfs/${encodeURIComponent(f.apiUrl)}/unread-programs`]));
  });

  it('tells a scanner without the list from one that failed', async () => {
    const { view } = load(id => {
      throw id === 'a' ? new HostError(404, null, 'unknown path', false) : new HostError(404, 'not_served', 'no registered scanner serves this Cloud Foundry');
    });
    const { outcomes, tooOld } = await view;
    expect(tooOld).toEqual([a]);
    expect(outcomes.map(o => [o.foundation.id, o.ok])).toEqual([['b', false]]);
  });

  it.each<[string, unknown]>([
    ['no list', { cf: '', total: 0 }],
    ['no total', { cf: '', droplets: [] }],
    ['a droplet without its programs', { cf: '', total: 1, droplets: [{ ...droplet, programs: null }] }],
    ['nothing', null],
  ])('counts an answer with %s as failed, never as none', async (_, value) => {
    expect((await load(() => value, [a]).view).outcomes.map(o => o.ok)).toEqual([false]);
  });
});
