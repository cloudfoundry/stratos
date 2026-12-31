// How the scanner of each foundation is doing.
import type { CoverageReport, Status } from './api';
import { uniqueFoundations, type Foundation, type VulnscanHost } from './host';
import { listIn, settle, unusable, type Outcome } from './summary';

export interface ScannerStatus {
  foundation: Foundation;
  /** The scanner's engines, its databases and the CFs it serves. */
  status: Outcome<Status>;
  /** How much of the whole CF is scanned. */
  coverage: Outcome<CoverageReport>;
}

/**
 * Both answers of every CF, asked at once, once per CF. Only a viewer
 * whose access gives the foundation scope gets the coverage of a CF.
 */
export async function loadStatus(host: VulnscanHost, fs: Foundation[], signal: AbortSignal): Promise<ScannerStatus[]> {
  const asked = uniqueFoundations(fs);
  const [status, coverage] = await Promise.all([
    settle(asked, async f => {
      const answer = await host.call<Status | null>(f.id, 'GET', `/v1/status?cf=${encodeURIComponent(f.apiUrl)}`, null, signal);
      listIn(answer?.cfs, 'Cloud Foundries');
      listIn(answer?.engines, 'engines');
      listIn(answer?.dbs, 'databases');
      return answer!;
    }, signal),
    settle(asked, async f => {
      const answer = await host.call<CoverageReport | null>(f.id, 'GET', `/v1/cfs/${encodeURIComponent(f.apiUrl)}/coverage?scope=foundation`, null, signal);
      if (typeof answer?.apps !== 'number') {
        throw unusable("The scanner's answer has no count of apps");
      }
      return answer;
    }, signal),
  ]);
  return asked.map((foundation, i) => ({ foundation, status: status[i], coverage: coverage[i] }));
}
