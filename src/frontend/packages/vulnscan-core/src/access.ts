// What the viewer may see on each foundation, and so which pages to offer.
import type { Access } from './api';
import { uniqueFoundations, type Foundation, type VulnscanHost } from './host';
import { settle, type Outcome } from './summary';

/** Every CF's access answer, asked at once, once per CF. */
export function loadAccess(host: VulnscanHost, fs: Foundation[], signal: AbortSignal): Promise<Outcome<Access>[]> {
  return settle(
    uniqueFoundations(fs),
    foundation => host.call<Access>(foundation.id, 'GET', `/v1/access?cf=${encodeURIComponent(foundation.apiUrl)}`, null, signal),
    signal,
  );
}

/** The pages worth offering: each one when any foundation that answered allows it. */
export function pagesFor(access: Outcome<Access>[]): { vulnerabilities: boolean; orgSummary: boolean; scannerStatus: boolean; cveLookup: boolean } {
  const answered = access.flatMap(o => (o.ok ? [o.value] : []));
  const seesFindings = answered.some(a => a.level === 'all' || a.level === 'visible');
  return {
    vulnerabilities: seesFindings,
    orgSummary: answered.some(a => a.level === 'all' || a.org_summary_orgs.length > 0),
    scannerStatus: answered.some(a => a.foundation_scope),
    cveLookup: seesFindings,
  };
}
