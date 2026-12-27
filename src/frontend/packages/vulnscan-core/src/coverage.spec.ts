import { describe, expect, it } from 'vitest';
import { FakeHost, foundation } from '../testing/fake-host';
import { loadCoverage } from './coverage';
import { HostError } from './host';

const a = foundation('a');
const b = foundation('b');

describe('loadCoverage', () => {
  it('asks each CF once, and a failure is that CF\'s outcome', async () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    const host = new FakeHost(call => {
      if (call.id === 'b') {
        throw new HostError(409, 'not_connected', 'not connected');
      }
      return { app_cf_states: {}, unparsed_runtime_droplets: 3 };
    });
    const outcomes = await loadCoverage(host, [a, aTwin, b], new AbortController().signal);

    expect(host.calls.map(call => [call.id, call.method, call.path])).toEqual([
      ['a', 'GET', `/v1/cfs/${encodeURIComponent(a.apiUrl)}/coverage`],
      ['b', 'GET', `/v1/cfs/${encodeURIComponent(b.apiUrl)}/coverage`],
    ]);
    expect(outcomes.map(o => (o.ok ? o.value.unparsed_runtime_droplets : o.coverage))).toEqual([3, 'not_connected']);
  });

  it.each([
    ['no count', {}],
    ['a null count', { unparsed_runtime_droplets: null }],
    ['a count that is text', { unparsed_runtime_droplets: '3' }],
  ])('takes an answer with %s as unread, never as a number', async (_name, count) => {
    const host = new FakeHost(() => ({ app_cf_states: {}, ...count }));
    const outcomes = await loadCoverage(host, [a], new AbortController().signal);

    expect(outcomes.map(o => (o.ok ? o.value : o.coverage))).toEqual(['unread']);
  });
});
