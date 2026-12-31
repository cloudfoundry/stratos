// How the scanner of each foundation is doing.
import type { Buildpack, CoverageReport, QueryBody, Status, Summary } from './api';
import { uniqueFoundations, type Foundation, type VulnscanHost } from './host';
import { counted, listIn, settle, unusable, type Outcome } from './summary';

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

export interface BuildpackCount {
  /** The different buildpack names in the running droplets with findings. */
  names: number;
  /** The running droplets with findings. */
  droplets: number;
}

/**
 * The buildpack count of every CF, once per CF. It is read apart from
 * loadStatus, so that a slow answer here holds nothing else back.
 */
export async function loadBuildpacks(host: VulnscanHost, fs: Foundation[], signal: AbortSignal): Promise<Outcome<BuildpackCount>[]> {
  return settle(uniqueFoundations(fs), async f => {
    // The droplets the view by buildpack asks for. That view has a row for each name, version and stack; only names are counted here.
    const body: QueryBody = { cf: f.apiUrl, scope: 'visible', droplets: ['running'] };
    const [list, summary] = await Promise.all([
      host.call<{ buildpacks: Buildpack[] } | null>(f.id, 'POST', '/v1/buildpacks', body, signal),
      host.call<Summary | null>(f.id, 'POST', '/v1/summary', body, signal),
    ]);
    const names = new Set(listIn(list?.buildpacks, 'buildpacks').map(b => b.name)).size;
    return { names, droplets: counted(summary).affected_droplets.running };
  }, signal);
}
