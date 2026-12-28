import { describe, expect, it } from 'vitest';
import { FakeHost, foundation, untilAborted } from '../testing/fake-host';
import type { Summary } from './api';
import { HostError } from './host';
import { EVERY, SEVERITIES, type Filters } from './query';
import { didAnswer, loadSummary } from './summary';

const a = foundation('a');
const b = foundation('b');
const c = foundation('c');

const anyFilters: Filters = { foundations: EVERY, orgs: EVERY, spaces: EVERY, apps: EVERY, severities: [...SEVERITIES], droplets: ['running'], vulnIds: [] };

function summary(bySeverity: Record<string, number>, affected: number, alsoReported: number): Summary {
  return { by_severity: bySeverity, affected_apps: affected, affected_droplets: { running: affected, deployable: 10 * affected, failed: 1 }, also_reported: alsoReported, app_states: {}, db_stale_apps: 0, scope: 'visible' };
}

const signal = () => new AbortController().signal;

describe('loadSummary', () => {
  it('adds counts over answered foundations', async () => {
    const answers: Record<string, Summary> = {
      a: summary({ CRITICAL: 1, HIGH: 2 }, 2, 1),
      b: summary({ HIGH: 3, LOW: 4 }, 3, 0),
    };
    const host = new FakeHost(call => answers[call.id]);
    const view = await loadSummary(host, [a, b, c], { ...anyFilters, foundations: { but: false, values: ['a', 'b'] } }, signal());

    expect(view.bySeverity).toEqual({ CRITICAL: 1, HIGH: 5, MEDIUM: 0, LOW: 4, NEGLIGIBLE: 0, UNKNOWN: 0 });
    expect(view.affectedApps).toBe(5);
    expect(view.groups).toEqual(['running']);
    expect(view.affectedDroplets).toEqual({ running: 5, deployable: 50, failed: 2 });
    expect(view.alsoReported).toBe(1);
    expect(view.outcomes.map(o => [o.foundation.id, o.ok])).toEqual([['a', true], ['b', true]]);
    expect(view.incomplete).toEqual([]);
    expect(host.calls.map(call => [call.id, call.method, call.path, call.body])).toEqual([
      ['a', 'POST', '/v1/summary', { cf: a.apiUrl, scope: 'visible', droplets: ['running'] }],
      ['b', 'POST', '/v1/summary', { cf: b.apiUrl, scope: 'visible', droplets: ['running'] }],
    ]);
  });

  it('says what the affected ones are of, unless a scanner that answered does not', async () => {
    const newer = (apps_total: number, unknown_apps: number): Summary => ({
      ...summary({ HIGH: 1 }, 1, 0), apps_total, instances: { set: { total: 5, affected: 2 }, running: { total: 4, affected: 1 }, unknown_apps },
    });
    const load = (answer: Record<string, Summary>) => loadSummary(new FakeHost(call => {
      if (!answer[call.id]) {
        throw new HostError(502, 'unreachable', 'no');
      }
      return answer[call.id];
    }), [a, b, c], anyFilters, signal());

    expect((await load({ a: newer(10, 0), b: newer(3, 2) })).of).toEqual({
      apps: 13, instances: { set: { total: 10, affected: 4 }, running: { total: 8, affected: 2 }, unknown_apps: 2 },
    });
    expect((await load({ a: newer(10, 0), b: summary({ HIGH: 1 }, 1, 0) })).of).toBeUndefined();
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

  // The host gives a coverage for no connection and for a 5xx. It passes
  // the scanner's other refusals on as they are: those are answers.
  it.each([
    ['429', new HostError(429, null, 'rate limited'), 'rate_limited', true],
    ['400', new HostError(400, null, 'droplets must be running or deployable'), 'rejected', true],
    ['400 without a message of its own', new HostError(400, null, 'Bad Request', false), 'unusable', true],
    ['404', new HostError(404, null, 'not found'), 'unusable', true],
    ['413', new HostError(413, null, 'request body too large'), 'unusable', true],
    ['499', new HostError(499, null, 'no'), 'unusable', true],
    ['400 with a coverage', new HostError(400, 'not_served', 'unknown cf'), 'not_served', false],
    ['404 with a coverage', new HostError(404, 'not_served', 'no scanner'), 'not_served', false],
    ['401', new HostError(401, 'refused', 'no'), 'refused', false],
    ['500', new HostError(500, null, 'no'), 'unreachable', false],
    ['no status', new HostError(0, null, 'no'), 'unreachable', false],
  ])('a HostError of %s says why the answer is missing, and whether there was one', async (_status, error, coverage, answered) => {
    const host = new FakeHost(() => {
      throw error;
    });
    const { incomplete } = await loadSummary(host, [a], anyFilters, signal());

    expect(incomplete).toEqual([{ foundation: a, ok: false, coverage, message: error.message }]);
    expect(incomplete.map(o => !o.ok && didAnswer(o.coverage))).toEqual([answered]);
  });

  // It answered, so it is not out of reach.
  it.each([
    ['no counts by severity', { ...summary({}, 9, 9), by_severity: null }],
    ['no counts by group of droplets', { ...summary({ HIGH: 9 }, 9, 9), affected_droplets: undefined }],
    ['no number of apps', { ...summary({ HIGH: 9 }, 9, 9), affected_apps: undefined }],
    ['nothing at all', null],
    ['text that is no JSON', new HostError(200, null, 'Http failure during parsing')],
  ])('counts the others when a foundation answers with %s, and marks it unread', async (_name, answer) => {
    const host = new FakeHost(call => {
      if (call.id === 'b') {
        return summary({ HIGH: 2 }, 1, 0);
      }
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    });
    const view = await loadSummary(host, [a, b], anyFilters, signal());

    expect(view.incomplete).toMatchObject([{ foundation: a, ok: false, coverage: 'unread' }]);
    expect([view.affectedApps, view.alsoReported, view.bySeverity.HIGH]).toEqual([1, 0, 2]);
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
