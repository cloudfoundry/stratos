import { Signal, signal } from '@angular/core';
import { App } from '@stratosui/vulnscan-core';

import type { AppDroplet } from '../src/features/app-tab/app-scan.service';

/** A droplet with the given findings by severity. */
export function droplet(guid: string, by: Record<string, number>, over: Partial<AppDroplet> = {}): AppDroplet {
  return { also_reported: 0, by_severity: by, db_stale: false, droplet_guid: guid, scan_state: 'scanned', ...over };
}

/** An app the scanner answers with. */
export function scannedApp(over: Partial<App> = {}): App {
  return {
    app_guid: 'app-1', cf: 'https://api.a.example.com', cf_state: 'STARTED', db_stale: false, deployable: [],
    last_success: '2026-12-01T10:00:00Z', name: 'my app', org_guid: 'o', org_name: 'org', running: [],
    scan_state: 'scanned', space_guid: 's', space_name: 'space', ...over,
  };
}

/** The endpoints service stand-in: says whether a scanner endpoint is registered. */
export function endpointsWith(scanner: boolean): { noConnectedEndpointOfType: () => Signal<boolean> } {
  return { noConnectedEndpointOfType: () => signal(!scanner) };
}
