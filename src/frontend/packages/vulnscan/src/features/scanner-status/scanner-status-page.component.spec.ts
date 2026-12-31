import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HostError } from '@stratosui/vulnscan-core';

import { foundation } from '../../../../vulnscan-core/testing/fake-host';
import { Answer, access, answering, openPage } from '../../../testing/open-page';
import { ScannerStatusPageComponent } from './scanner-status-page.component';

const HOUR = 3600;
const status = {
  cfs: [{ cf: foundation('a').apiUrl, last_complete_pass: '2026-12-30T10:00:00Z', last_pass_ok: true, pass_in_progress: false }, { cf: 'https://api.other.example.com', last_pass_ok: false, pass_in_progress: true }],
  primary_engine: 'trivy',
  engines: [{ name: 'trivy', sha256: 'aaa111' }, { name: 'grype', sha256: 'bbb222' }],
  dbs: [
    { engine: 'grype', digest: 'sha256:g', stale: true, age_seconds: 100 * HOUR, built_at: '2026-12-26T16:00:00Z', adopted_at: '2026-12-26T18:00:00Z' },
    { engine: 'trivy', digest: 'sha256:t', stale: false, age_seconds: 5 * HOUR, built_at: '2026-12-30T16:00:00Z', adopted_at: '2026-12-30T18:00:00Z' },
  ],
};
const coverage = {
  scope: 'foundation', apps: 40, app_states: { scanned: 37, failed: 1, unsupported: 2 }, droplets: 41, droplet_states: { scanned: 39, failed: 2, paused: 1 },
  failure_reasons: { 'droplet too large': 2 }, lifecycles: { buildpack: 39, docker: 2 }, unparsed_runtime_droplets: 3, db_stale_apps: 4,
  last_complete_pass: '2026-12-30T10:00:00Z', last_pass_ok: true, dbs: [],
};
const answers = (over: Record<string, Answer> = {}) => answering({ access: () => access(), status: () => status, coverage: () => coverage, ...over });
const open = (answer = answers(), served = [foundation('a')]) => openPage(ScannerStatusPageComponent, '/vulnscan/status', answer, served);

describe('ScannerStatusPageComponent', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('shows the engines, the databases and how much is scanned', async () => {
    const p = await open();
    expect(TestBed.inject(Title).getTitle()).toContain('Scanner status');
    expect(p.texts('h1')).toEqual(['Scanner status']);
    expect(p.texts('h2')).toEqual(['CF a']);
    expect(p.texts('[data-test="last-check"]')[0]).toMatch(/^Last complete check for apps: Dec 30, 2026/);
    expect(p.texts('[data-test="serves"] li')).toEqual([foundation('a').apiUrl, 'https://api.other.example.com']);
    expect(p.texts('[data-test="engine"]')).toEqual(['trivy (primary): SHA-256 aaa111', 'grype: SHA-256 bbb222']);
    expect(p.texts('[data-test="apps"] li')).toEqual(['37 scanned', '1 failed to scan', '2 not supported']);
    expect(p.texts('[data-test="droplets"] li')).toEqual(['39 scanned', '2 failed to scan', '1 paused']);
    expect(p.texts('[data-test="kinds"] li')).toEqual(['39 buildpack', '2 docker']);
    expect(p.texts('[data-test="failures"] li')).toEqual(['2 droplet too large']);
  });

  it('flags a database that is out of date in words', async () => {
    const p = await open();
    const rows = p.texts('[data-test="database"]');
    expect(rows[0]).toMatch(/^grype out of date Dec 26, 2026, .* 4 days/);
    expect(rows[1]).toMatch(/^trivy up to date Dec 30, 2026, .* 5 hours/);
    expect(p.texts('[data-test="problem"]')).toEqual([
      'The vulnerability database of grype is out of date, so newer vulnerabilities are not in it',
      'The results of 4 apps come from an old vulnerability database',
      '3 running droplets have a program whose version could not be read',
    ]);
  });

  it.each([[276, 437, ['0', 'region', 'Vulnerability databases of CF a']], [910, 910, [null, null, null]]])('makes the databases a named Tab stop only while they scroll: %i of %i px', async (client, scroll, expected) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(client);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scroll);
    const p = await open();
    const box = p.all('table')[0].parentElement!;
    expect(['tabindex', 'role', 'aria-label'].map(name => box.getAttribute(name))).toEqual(expected);
  });

  it('says that the check for apps failed or never finished', async () => {
    const p = await open(answers({ coverage: () => ({ ...coverage, last_complete_pass: undefined, last_pass_ok: false }) }));
    expect(p.texts('[data-test="last-check"]')).toEqual(['Last complete check for apps: none yet']);
    TestBed.resetTestingModule();
    const q = await open(answers({ coverage: () => ({ ...coverage, last_pass_ok: false }) }));
    expect(q.texts('[data-test="problem"]')[0]).toBe('The last check for new apps did not finish');
  });

  it('shows only the CFs whose whole a viewer may see', async () => {
    const p = await open(answers({ 'b access': () => access({ level: 'visible', foundation_scope: false }) }), [foundation('a'), foundation('b')]);
    expect(p.texts('h2')).toEqual(['CF a']);
    expect(p.asked('/v1/status').map(c => c.id)).toEqual(['a']);
  });

  it('is hidden without the foundation scope', async () => {
    const p = await open(answers({ access: () => access({ level: 'visible', foundation_scope: false }) }));
    expect(p.texts('[data-test="none-visible"]')).toEqual(['The status of the scanners is for administrators and global auditors']);
    expect(p.asked('/v1/status')).toEqual([]);
    expect(p.all('[data-test="switch-status"]')).toEqual([]);
  });

  it('keeps what it has of a CF when one answer fails, and asks again', async () => {
    let busy = true;
    const p = await open(answers({ coverage: () => { if (busy) { throw new HostError(429, null, 'slow down'); } return coverage; } }));
    expect(p.texts('[data-test="gap"]')).toEqual(['CF a: how much of it is scanned could not be read. The scanner is asked too often, try again shortly']);
    expect(p.all('[data-test="engine"]')).toHaveLength(2);
    expect(p.all('[data-test="apps"]')).toEqual([]);
    busy = false;
    await p.click('[data-test="refresh"]');
    expect(p.all('[data-test="gap"]')).toEqual([]);
    expect(p.all('[data-test="apps"]')).toHaveLength(1);
  });

  it('names a CF once when neither answer came', async () => {
    const down = () => { throw new HostError(502, 'unreachable', 'no'); };
    const p = await open(answers({ status: down, coverage: down }));
    expect(p.texts('[data-test="gap"]')).toEqual(['CF a: unreachable']);
    expect(p.all('h2')).toEqual([]);
  });

  it.each([[1, 'one CF of two'], [2, 'every CF']])('asks again for access that could not be read: %i, %s', async down => {
    let busy = true;
    const refused = () => { if (busy) { throw new HostError(502, 'unreachable', 'no'); } return access(); };
    const p = await open(answers({ 'b access': refused, ...(down === 2 ? { 'a access': refused } : {}) }), [foundation('a'), foundation('b')]);
    expect(p.texts('[data-test="gap"]')).toEqual(down === 2 ? ['CF a: unreachable', 'CF b: unreachable'] : ['CF b: unreachable']);
    busy = false;
    await p.click('[data-test="refresh"]');
    expect(p.all('[data-test="gap"]')).toEqual([]);
    expect(p.texts('h2')).toEqual(['CF a', 'CF b']);
    expect(document.activeElement).toBe(p.all('[data-test="refresh"]')[0]);
  });
});
