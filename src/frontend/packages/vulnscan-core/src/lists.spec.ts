import { describe, expect, it } from 'vitest';
import { foundation } from '../testing/fake-host';
import type { Buildpack, CVE, Package } from './api';
import type { Foundation } from './host';
import { mergeBuildpacks, mergeCVEs, mergePackages, sumCounts, sumSeverities } from './lists';
import type { Outcome } from './summary';

const a = foundation('a');
const b = foundation('b');
const c = foundation('c');

const ok = <T>(f: Foundation, value: T): Outcome<T> => ({ foundation: f, ok: true, value });
const failed = <T>(f = c): Outcome<T> => ({ foundation: f, ok: false, coverage: 'refused', message: 'refused' });

function cve(id: string, over: Partial<CVE> = {}): CVE {
  return { vuln_id: id, severity: 'HIGH', headline: true, fix_available: false, engines: ['grype'], droplets: 1, apps: 1, orgs: 1, ...over };
}

function pkg(name: string, installed: string, over: Partial<Package> = {}): Package {
  return { name, installed, by_severity: {}, also_reported: 0, engines: ['grype'], vuln_ids: 1, droplets: 1, apps: 1, ...over };
}

function buildpack(name: string, version: string, stack: string, over: Partial<Buildpack> = {}): Buildpack {
  return { name, version, stack, by_severity: {}, also_reported: 0, engines: ['grype'], droplets: 1, apps: 1, ...over };
}

const cves = (f: Foundation, ...list: CVE[]) => ok(f, { cves: list });
const packages = (f: Foundation, ...list: Package[]) => ok(f, { packages: list });
const buildpacks = (f: Foundation, ...list: Buildpack[]) => ok(f, { buildpacks: list });

describe('mergeCVEs', () => {
  it('takes the first title there is, in the order of the answers', () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1'), cve('CVE-2', { title: 'first' }), cve('CVE-3')),
      cves(b, cve('CVE-1', { title: 'from b' }), cve('CVE-2', { title: 'second' }), cve('CVE-3')),
    ]);
    expect(merged.map(c => [c.vuln_id, c.title])).toEqual([['CVE-1', 'from b'], ['CVE-2', 'first'], ['CVE-3', undefined]]);
  });

  it('keys by vuln_id and sums droplets, apps and orgs', () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1', { droplets: 2, apps: 1, orgs: 1 }), cve('CVE-2')),
      cves(b, cve('CVE-1', { droplets: 3, apps: 2, orgs: 2 })),
      failed(),
    ]);
    expect(merged.map(x => [x.vuln_id, x.droplets, x.apps, x.orgs])).toEqual([
      ['CVE-1', 5, 3, 3],
      ['CVE-2', 1, 1, 1],
    ]);
  });

  it('fix_available is true when any foundation has a fix', () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1', { fix_available: false }), cve('CVE-2', { fix_available: false })),
      cves(b, cve('CVE-1', { fix_available: true }), cve('CVE-2', { fix_available: false })),
    ]);
    expect(merged.map(x => [x.vuln_id, x.fix_available])).toEqual([
      ['CVE-1', true],
      ['CVE-2', false],
    ]);
  });

  it("headline is true when any foundation's primary engine reported it", () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1', { headline: false }), cve('CVE-2', { headline: false })),
      cves(b, cve('CVE-1', { headline: true }), cve('CVE-2', { headline: false })),
    ]);
    expect(merged.map(x => [x.vuln_id, x.headline])).toEqual([
      ['CVE-1', true],
      ['CVE-2', false],
    ]);
  });

  it("takes the highest severity in the scanner's order", () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1', { severity: 'MEDIUM' }), cve('CVE-2', { severity: 'UNKNOWN' }), cve('CVE-3', { severity: 'LOW' })),
      cves(b, cve('CVE-1', { severity: 'CRITICAL' }), cve('CVE-2', { severity: 'NEGLIGIBLE' }), cve('CVE-3', { severity: 'HIGH' })),
      cves(c, cve('CVE-1', { severity: 'HIGH' }), cve('CVE-2', { severity: 'UNKNOWN' })),
    ]);
    expect(Object.fromEntries(merged.map(x => [x.vuln_id, x.severity]))).toEqual({ 'CVE-1': 'CRITICAL', 'CVE-2': 'NEGLIGIBLE', 'CVE-3': 'HIGH' });
  });

  it('takes the severity from headline entries when there are any, as the scanner does', () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1', { headline: true, severity: 'LOW' })),
      cves(b, cve('CVE-1', { headline: false, severity: 'CRITICAL' })),
    ]);
    expect(merged).toMatchObject([{ vuln_id: 'CVE-1', headline: true, severity: 'LOW' }]);
  });

  it('engines are the sorted union', () => {
    const merged = mergeCVEs([cves(a, cve('CVE-1', { engines: ['trivy'] })), cves(b, cve('CVE-1', { engines: ['grype', 'trivy'] }))]);
    expect(merged[0].engines).toEqual(['grype', 'trivy']);
  });

  it('reads missing engines as none', () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-1', { engines: null as unknown as string[] }), cve('CVE-2')),
      cves(b, cve('CVE-2', { engines: null as unknown as string[] })),
    ]);
    expect(merged.map(x => x.engines)).toEqual([[], ['grype']]);
  });

  it('lists headline first, then worst first, then by vuln_id, as the scanner does', () => {
    const merged = mergeCVEs([
      cves(a, cve('CVE-4', { headline: false, severity: 'CRITICAL' }), cve('CVE-3', { severity: 'LOW' })),
      cves(b, cve('CVE-2', { severity: 'CRITICAL' }), cve('CVE-1', { severity: 'LOW' })),
    ]);
    expect(merged.map(x => x.vuln_id)).toEqual(['CVE-2', 'CVE-1', 'CVE-3', 'CVE-4']);
  });
});

describe('answers from two endpoints at one CF', () => {
  const aTwin = { ...foundation('a2'), apiUrl: a.apiUrl };

  it('are counted once', () => {
    expect(mergeCVEs([cves(a, cve('CVE-1', { droplets: 2 })), cves(aTwin, cve('CVE-1', { droplets: 2 }))])[0].droplets).toBe(2);
    expect(mergePackages([packages(a, pkg('zlib', '1.3', { droplets: 2 })), packages(aTwin, pkg('zlib', '1.3', { droplets: 2 }))])[0].droplets).toBe(2);
    expect(mergeBuildpacks([buildpacks(a, buildpack('go', '1.10', 'cflinuxfs4')), buildpacks(aTwin, buildpack('go', '1.10', 'cflinuxfs4'))])[0].droplets).toBe(1);
  });

  it('a failed endpoint does not hide the other', () => {
    expect(mergeCVEs([failed(a), cves(aTwin, cve('CVE-1', { droplets: 2 }))])[0].droplets).toBe(2);
  });
});

describe('mergePackages', () => {
  it('keys by name and installed and sums droplets, apps and also_reported', () => {
    const merged = mergePackages([
      packages(a, pkg('openssl', '3.0.1', { droplets: 2, apps: 2, also_reported: 1 }), pkg('openssl', '3.0.2')),
      packages(b, pkg('openssl', '3.0.1', { droplets: 4, apps: 3, also_reported: 2 }), pkg('zlib', '1.3')),
      failed(),
    ]);
    expect(merged.map(x => [x.name, x.installed, x.droplets, x.apps, x.also_reported])).toEqual([
      ['openssl', '3.0.1', 6, 5, 3],
      ['openssl', '3.0.2', 1, 1, 0],
      ['zlib', '1.3', 1, 1, 0],
    ]);
  });

  it('reads missing severity counts as none', () => {
    const none = null as unknown as Record<string, number>;
    const merged = mergePackages([
      packages(a, pkg('curl', '8', { by_severity: none }), pkg('openssl', '3', { by_severity: none })),
      packages(b, pkg('curl', '8', { by_severity: { LOW: 1 } }), pkg('openssl', '3', { by_severity: none })),
    ]);
    expect(merged.map(x => x.by_severity)).toEqual([{ LOW: 1 }, {}]);
  });

  it('adds by_severity', () => {
    const merged = mergePackages([
      packages(a, pkg('openssl', '3.0.1', { by_severity: { CRITICAL: 1, HIGH: 2 } })),
      packages(b, pkg('openssl', '3.0.1', { by_severity: { HIGH: 3, LOW: 1 } })),
    ]);
    expect(merged[0].by_severity).toEqual({ CRITICAL: 1, HIGH: 5, LOW: 1 });
  });

  it('vuln_ids is the largest count, since foundations share vulnerabilities', () => {
    const merged = mergePackages([packages(a, pkg('openssl', '3.0.1', { vuln_ids: 4 })), packages(b, pkg('openssl', '3.0.1', { vuln_ids: 6 }))]);
    expect(merged[0].vuln_ids).toBe(6);
  });
});

describe('mergeBuildpacks', () => {
  it('keys by name, version and stack and sums the counts and by_severity', () => {
    const merged = mergeBuildpacks([
      buildpacks(a, buildpack('go', '1.10', 'cflinuxfs4', { droplets: 2, apps: 2, also_reported: 1, by_severity: { HIGH: 2 } }), buildpack('go', '1.10', 'cflinuxfs3')),
      buildpacks(b, buildpack('go', '1.10', 'cflinuxfs4', { droplets: 1, apps: 1, also_reported: 3, by_severity: { HIGH: 1, LOW: 4 } }), buildpack('go', '1.9', 'cflinuxfs4')),
      failed(),
    ]);
    expect(merged.map(x => [x.name, x.version, x.stack, x.droplets, x.apps, x.also_reported, x.by_severity])).toEqual([
      ['go', '1.10', 'cflinuxfs3', 1, 1, 0, {}],
      ['go', '1.10', 'cflinuxfs4', 3, 3, 4, { HIGH: 3, LOW: 4 }],
      ['go', '1.9', 'cflinuxfs4', 1, 1, 0, {}],
    ]);
  });
});

describe('the engines of packages and buildpacks', () => {
  it('are those of every foundation, each once, in order, and none when a scanner names none', () => {
    const none = undefined as unknown as string[];
    const [curl, zlib] = mergePackages([
      packages(a, pkg('curl', '8', { engines: ['trivy'] }), pkg('zlib', '1', { engines: none })),
      packages(b, pkg('curl', '8', { engines: ['grype', 'trivy'] })),
    ]);
    expect([curl.engines, zlib.engines]).toEqual([['grype', 'trivy'], []]);
    const [go] = mergeBuildpacks([
      buildpacks(a, buildpack('go', '1', 'cflinuxfs4', { engines: none })),
      buildpacks(b, buildpack('go', '1', 'cflinuxfs4', { engines: ['trivy', 'grype'] })),
    ]);
    expect(go.engines).toEqual(['grype', 'trivy']);
  });
});

describe('the sums over a list', () => {
  it('adds each named count over the rows', () => {
    expect(sumCounts([cve('CVE-1', { apps: 2, droplets: 3 }), cve('CVE-2', { apps: 4 })], ['apps', 'droplets'])).toEqual({ apps: 6, droplets: 4 });
    expect(sumCounts([], ['apps'])).toEqual({ apps: 0 });
  });

  it('adds the severity counts, a row without any as none', () => {
    expect(sumSeverities([
      pkg('curl', '8', { by_severity: { HIGH: 2, LOW: 1 } }),
      pkg('zlib', '1', { by_severity: null as unknown as Record<string, number> }),
      pkg('openssl', '3', { by_severity: { HIGH: 1 } }),
    ])).toEqual({ HIGH: 3, LOW: 1 });
  });
});
