import { describe, expect, it } from 'vitest';
import { FakeHost, foundation, untilAborted } from '../testing/fake-host';
import type { Summary } from './api';
import { HostError } from './host';
import type { Filters } from './query';
import { loadSummary } from './summary';

const a = foundation('a');
const b = foundation('b');
const c = foundation('c');

const anyFilters: Filters = { foundations: [], orgs: [], spaces: [], apps: [], severities: [], droplets: 'running', vulnIds: [] };

function summary(bySeverity: Record<string, number>, affected: number, alsoReported: number): Summary {
  return { by_severity: bySeverity, affected_apps: affected, also_reported: alsoReported, app_states: {}, db_stale_apps: 0, scope: 'visible' };
}

const signal = () => new AbortController().signal;

describe('loadSummary', () => {
  it('adds counts over answered foundations', async () => {
    const answers: Record<string, Summary> = {
      a: summary({ CRITICAL: 1, HIGH: 2 }, 2, 1),
      b: summary({ HIGH: 3, LOW: 4 }, 3, 0),
    };
    const host = new FakeHost(call => answers[call.id]);
    const view = await loadSummary(host, [a, b, c], { ...anyFilters, foundations: ['a', 'b'] }, signal());

    expect(view.bySeverity).toEqual({ CRITICAL: 1, HIGH: 5, MEDIUM: 0, LOW: 4, NEGLIGIBLE: 0, UNKNOWN: 0 });
    expect(view.affectedApps).toBe(5);
    expect(view.alsoReported).toBe(1);
    expect(view.outcomes.map(o => [o.foundation.id, o.ok])).toEqual([['a', true], ['b', true]]);
    expect(view.incomplete).toEqual([]);
    expect(host.calls.map(call => [call.id, call.method, call.path, call.body])).toEqual([
      ['a', 'POST', '/v1/summary', { cf: a.apiUrl, scope: 'visible', droplets: 'running' }],
      ['b', 'POST', '/v1/summary', { cf: b.apiUrl, scope: 'visible', droplets: 'running' }],
    ]);
  });

  it('two endpoints at one CF are counted once', async () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    const host = new FakeHost(() => summary({ CRITICAL: 1 }, 1, 1));
    const view = await loadSummary(host, [a, aTwin], anyFilters, signal());

    expect(view.bySeverity.CRITICAL).toBe(1);
    expect(view.affectedApps).toBe(1);
    expect(view.outcomes.map(o => o.foundation.id)).toEqual(['a']);
    expect(host.calls.map(call => call.id)).toEqual(['a']);
  });

  it('a refused foundation is incomplete, not zero', async () => {
    const host = new FakeHost(call => {
      if (call.id === 'b') {
        throw new HostError(403, 'refused', 'the scanner refused the token');
      }
      return summary({ CRITICAL: 1 }, 1, 2);
    });
    const view = await loadSummary(host, [a, b], anyFilters, signal());

    expect(view.incomplete).toHaveLength(1);
    expect(view.incomplete[0]).toEqual({ foundation: b, ok: false, coverage: 'refused', message: 'the scanner refused the token' });
    expect(view.outcomes).toHaveLength(2);
    expect(view.bySeverity).toEqual({ CRITICAL: 1, HIGH: 0, MEDIUM: 0, LOW: 0, NEGLIGIBLE: 0, UNKNOWN: 0 });
    expect(view.affectedApps).toBe(1);
    expect(view.alsoReported).toBe(2);
  });

  it('a thrown non-HostError is unreachable', async () => {
    const host = new FakeHost(() => {
      throw new TypeError('Failed to fetch');
    });
    const view = await loadSummary(host, [a], anyFilters, signal());

    expect(view.incomplete).toEqual([{ foundation: a, ok: false, coverage: 'unreachable', message: 'Failed to fetch' }]);
    expect(view.affectedApps).toBe(0);
  });

  it('a HostError without a coverage is unreachable', async () => {
    const host = new FakeHost(() => {
      throw new HostError(429, null, 'rate limited');
    });
    const view = await loadSummary(host, [a], anyFilters, signal());

    expect(view.incomplete).toEqual([{ foundation: a, ok: false, coverage: 'unreachable', message: 'rate limited' }]);
  });

  it('aborting the signal aborts every call', async () => {
    const host = new FakeHost(call => untilAborted(call.signal));
    const controller = new AbortController();
    const loading = loadSummary(host, [a, b], anyFilters, controller.signal);
    controller.abort();

    await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    expect(host.calls).toHaveLength(2);
    expect(host.calls.every(call => call.signal.aborted)).toBe(true);
  });
});
