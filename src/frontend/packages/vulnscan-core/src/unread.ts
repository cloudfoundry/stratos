// The programs whose version the scanners could not read, so that someone
// can look at them.
import type { UnreadPrograms } from './api';
import { uniqueFoundations, type Foundation, type VulnscanHost } from './host';
import { listIn, settleNewer, unusable, type Outcome } from './summary';

export interface UnreadView {
  /** Of the CFs asked, but for those in tooOld. */
  outcomes: Outcome<UnreadPrograms>[];
  /** The foundations whose scanner is from before it had the list. */
  tooOld: Foundation[];
}

/** Every CF's list, asked at once, once per CF. */
export function loadUnread(host: VulnscanHost, fs: Foundation[], signal: AbortSignal): Promise<UnreadView> {
  return settleNewer(
    uniqueFoundations(fs),
    async foundation => whole(await host.call<UnreadPrograms | null>(foundation.id, 'GET', `/v1/cfs/${encodeURIComponent(foundation.apiUrl)}/unread-programs`, null, signal)),
    signal,
  );
}

/** The answer, when it has all that the rows are made of. */
function whole(answer: UnreadPrograms | null): UnreadPrograms {
  listIn(answer?.droplets, 'droplets').forEach(d => listIn(d.programs, 'programs of a droplet'));
  if (typeof answer?.total !== 'number') {
    throw unusable("The scanner's answer does not say how many droplets there are");
  }
  return answer;
}
