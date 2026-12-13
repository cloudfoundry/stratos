import { describe, expect, it } from 'vitest';
import { FakeHost, foundation } from '../testing/fake-host';
import type { Access } from './api';
import { loadAccess, pagesFor } from './access';
import { HostError } from './host';
import type { Outcome } from './summary';

const a = foundation('a');
const b = foundation('b');

function answered(level: string, foundationScope: boolean, orgSummaryOrgs: string[] = []): Outcome<Access> {
  // The spec at e132007 has levels all, visible and none; the scanner's
  // org summary change adds org_summary, so the cast lets the table use it.
  const value = { cf: a.apiUrl, level: level as Access['level'], foundation_scope: foundationScope, manage: false, org_summary_orgs: orgSummaryOrgs };
  return { foundation: a, ok: true, value };
}

const none = { vulnerabilities: false, orgSummary: false, scannerStatus: false, cveLookup: false };

describe('pagesFor', () => {
  it.each([
    ['all', answered('all', true, ['o1', 'o2']), { vulnerabilities: true, orgSummary: true, scannerStatus: true, cveLookup: true }],
    ['visible', answered('visible', false), { ...none, vulnerabilities: true, cveLookup: true }],
    ['org_summary', answered('org_summary', false, ['o1']), { ...none, orgSummary: true }],
    ['none', answered('none', false), none],
  ])('level %s', (_level, outcome, pages) => {
    expect(pagesFor([outcome])).toEqual(pages);
  });

  it('offers a page when any foundation allows it', () => {
    expect(pagesFor([answered('none', false), answered('visible', false)])).toEqual({ ...none, vulnerabilities: true, cveLookup: true });
  });

  it('a failed foundation offers nothing', () => {
    expect(pagesFor([{ foundation: b, ok: false, coverage: 'refused', message: 'no' }])).toEqual(none);
  });
});

describe('loadAccess', () => {
  it('two endpoints at one CF are asked once', async () => {
    const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };
    const host = new FakeHost(() => ({ cf: a.apiUrl, level: 'all', foundation_scope: true, manage: false, org_summary_orgs: [] }));
    const outcomes = await loadAccess(host, [a, aTwin, b], new AbortController().signal);

    expect(outcomes.map(o => o.foundation.id)).toEqual(['a', 'b']);
    expect(host.calls.map(call => call.id)).toEqual(['a', 'b']);
  });

  it('asks each foundation for the access of its CF', async () => {
    const host = new FakeHost(call => {
      if (call.id === 'b') {
        throw new HostError(409, 'not_connected', 'not connected');
      }
      return { cf: a.apiUrl, level: 'visible', foundation_scope: false, manage: false, org_summary_orgs: [] } satisfies Access;
    });
    const outcomes = await loadAccess(host, [a, b], new AbortController().signal);

    expect(host.calls.map(call => [call.id, call.method, call.path])).toEqual([
      ['a', 'GET', `/v1/access?cf=${encodeURIComponent(a.apiUrl)}`],
      ['b', 'GET', `/v1/access?cf=${encodeURIComponent(b.apiUrl)}`],
    ]);
    expect(outcomes.map(o => (o.ok ? o.value.level : o.coverage))).toEqual(['visible', 'not_connected']);
  });
});
