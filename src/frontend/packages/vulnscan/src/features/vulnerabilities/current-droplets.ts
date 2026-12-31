import { App, sumSeverities } from '@stratosui/vulnscan-core';

import { severityCounts } from './lists';

type Droplets = App['running'];

/** That one of an app's current droplets was not scanned; empty when each was. A stale one was, with an older database. */
function notScanned(droplets: Droplets): string {
  if (droplets.every(d => d.scan_state === 'scanned' || d.scan_state === 'stale')) {
    return '';
  }
  return droplets.length > 1 ? 'not every current droplet is fully scanned' : 'the current droplet is not fully scanned';
}

/** How many findings they have. */
export function countOf(droplets: Droplets): number {
  return Object.values(sumSeverities(droplets)).reduce((sum, n) => sum + n, 0);
}

/** Their findings by severity. That there are none is known only of droplets that were scanned. */
export function knownCounts(droplets: Droplets): string {
  const counts = severityCounts(sumSeverities(droplets));
  return counts === severityCounts({}) && notScanned(droplets) ? 'not known' : counts;
}

/** The findings by severity of an app's current droplets, with what is not known of them. */
export function currentCounts(droplets: Droplets): string {
  return droplets.length === 0
    ? 'not known, the app has no current droplet'
    : [knownCounts(droplets), notScanned(droplets)].filter(Boolean).join(', ');
}

/**
 * What an empty list of findings means of an app's current droplets. Never
 * an all-clear: the scanner names the programs whose version could not be
 * read only of apps that run, and does not say of an app whether it does.
 */
export function noneIn(droplets: Droplets): string {
  if (countOf(droplets) > 0) {
    return 'The findings counted above are not listed';
  }
  const missing = notScanned(droplets);
  return missing ? `No vulnerabilities are known, but ${missing}` : 'No vulnerabilities found in what could be checked';
}
