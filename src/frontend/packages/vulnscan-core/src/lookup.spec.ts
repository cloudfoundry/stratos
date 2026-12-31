import { describe, expect, it } from 'vitest';
import type { CoverageReport } from './api';
import { readVulnId, uncheckedApps } from './lookup';

describe('readVulnId', () => {
  it.each([
    ['CVE-2024-1234', 'CVE-2024-1234'],
    ['  cve-2024-1234567 ', 'CVE-2024-1234567'],
    // The scanner compares exactly, and has these groups in lower case.
    ['GHSA-9qr9-h5gf-34mp', 'GHSA-9qr9-h5gf-34mp'],
    ['ghsa-9QR9-H5GF-34MP', 'GHSA-9qr9-h5gf-34mp'],
    ['go-2022-0969', 'GO-2022-0969'],
  ])('reads %s as %s', (text, id) => {
    expect(readVulnId(text)).toBe(id);
  });

  it.each(['', 'log4j', 'CVE-2024-123', 'CVE-24-1234', 'CVE-2024-1234 CVE-2024-1235', 'GHSA-9qr9-h5gf', 'GHSA-aaaa-bbbb-cccc', 'GO-2022', 'RHSA-2024:1234'])('rejects %j', text => {
    expect(readVulnId(text)).toBeNull();
  });
});

describe('uncheckedApps', () => {
  const of = (app_states: Record<string, number>) => uncheckedApps({ app_states } as CoverageReport);

  it('counts the apps with a droplet that has no result', () => {
    expect(of({ scanned: 10, stale: 5, no_droplet: 7, failed: 1, pending: 2, unscanned: 4, unsupported: 8 })).toBe(15);
  });

  it('counts a state it does not know as not checked', () => {
    expect(of({ scanned: 10, paused: 3 })).toBe(3);
  });
});
