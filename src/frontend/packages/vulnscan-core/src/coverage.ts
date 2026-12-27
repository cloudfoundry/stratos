// What the scanner could not read on each foundation.
import type { CoverageReport } from './api';
import { uniqueFoundations, type Foundation, type VulnscanHost } from './host';
import { settle, unusable, type Outcome } from './summary';

/** The answer, when it has the count: without one it would pass for none. */
function counted(answer: CoverageReport | null): CoverageReport {
  if (typeof answer?.unparsed_runtime_droplets !== 'number') {
    throw unusable("The scanner's answer has no count of unread runtimes");
  }
  return answer;
}

/** Every CF's coverage answer, asked at once, once per CF. */
export function loadCoverage(host: VulnscanHost, fs: Foundation[], signal: AbortSignal): Promise<Outcome<CoverageReport>[]> {
  return settle(
    uniqueFoundations(fs),
    async foundation => counted(await host.call<CoverageReport>(foundation.id, 'GET', `/v1/cfs/${encodeURIComponent(foundation.apiUrl)}/coverage`, null, signal)),
    signal,
  );
}
