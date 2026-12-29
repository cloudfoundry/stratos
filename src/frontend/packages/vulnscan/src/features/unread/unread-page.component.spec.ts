import { provideLocationMocks } from '@angular/common/testing';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { AuthSignalService, PageHeaderComponent } from '@stratosui/core';
import { Foundation, HostError, UnreadPrograms } from '@stratosui/vulnscan-core';

import { FakeCall, FakeHost, foundation } from '../../../../vulnscan-core/testing/fake-host';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { VULNSCAN_ROUTES } from '../../vulnscan-routing.module';
import { UnreadPageComponent } from './unread-page.component';

type Droplet = UnreadPrograms['droplets'][number];

const node = { name: 'node', file: 'app/bin/node', owner: 'app', reason: 'no version found' };
const droplet = (app_name: string, over: Partial<Droplet> = {}): Droplet => ({
  app_guid: `g-${app_name}`, app_name, org_guid: 'o', org_name: 'sales', space_guid: 's', space_name: 'prod', droplet_guid: `d-${app_name}`,
  programs_total: 1, programs: [node], ...over,
});
const list = (...droplets: Droplet[]): UnreadPrograms => ({ cf: '', total: droplets.length, droplets });

async function open(answer: (call: FakeCall) => unknown, served: Foundation[] = [foundation('a')], host = new FakeHost(answer, { served, unserved: 0 })) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(VULNSCAN_ROUTES), provideLocationMocks(),
      { provide: AuthSignalService, useValue: { sessionData: signal({ config: {} }) } },
      { provide: VULNSCAN_HOST, useValue: host },
    ],
  });
  TestBed.overrideComponent(UnreadPageComponent, { remove: { imports: [PageHeaderComponent] }, add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
  const harness = await RouterTestingHarness.create();
  document.body.append(harness.fixture.nativeElement);
  await harness.navigateByUrl('/vulnscan/unread');
  await harness.fixture.whenStable();
  const all = (selector: string) => Array.from((harness.fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(selector));
  const text = (e: HTMLElement) => e.textContent!.replace(/\s+/g, ' ').trim();
  return {
    host, all,
    click: async (selector: string, label?: string) => {
      const target = all(selector).find(e => label === undefined || text(e) === label);
      expect(target, `${selector} ${label ?? ''}`).toBeDefined();
      target!.focus();
      target!.click();
      await harness.fixture.whenStable();
    },
    texts: (selector: string) => all(selector).map(text),
    headers: () => all('thead th').map(th => th.dataset['key']),
    rows: () => all('tbody tr').map(tr => Array.from(tr.querySelectorAll('td')).map(td => text(td).replace(/ ?(Next|Back to) .*/, ''))).filter(cells => cells.length > 2),
  };
}

describe('UnreadPageComponent', () => {
  afterEach(() => localStorage.clear());

  it('lists each program with its app, where it runs, its file and the reason', async () => {
    const php = { name: 'php', file: '<b>php</b>', owner: 'app', reason: 'a pre-release' };
    const p = await open(() => list(droplet('shop', { programs_total: 2, programs: [node, php] }), droplet('cart', { org_name: 'it' })));
    expect(TestBed.inject(Title).getTitle()).toContain('Programs that could not be read');
    expect(p.texts('h1')).toEqual(['Programs that could not be read']);
    expect(p.texts('[data-test="unread-about"]')[0]).toContain('Not checked does not mean harmful');
    expect(p.headers()).toEqual(['app', 'org', 'space', 'program', 'file', 'reason']);
    expect(p.rows()).toEqual([
      ['cart', 'it', 'prod', 'node', 'app/bin/node', 'no version found'],
      ['shop', 'sales', 'prod', 'node', 'app/bin/node', 'no version found'],
      ['shop', 'sales', 'prod', 'php', '<b>php</b>', 'a pre-release'],
    ]);
    expect(p.all('tbody a[href="/fake/a/apps/g-cart"]').map(a => a.textContent!.trim())).toEqual(['cart']);
  });

  it('still has the app of a droplet whose programs are not all there', async () => {
    const p = await open(() => list(
      droplet('a', { programs_total: 0, programs: [] }), droplet('b', { programs_total: 51, programs: [node] }), droplet('c', { programs_total: 3, programs: [] }),
    ));
    expect(p.rows().map(cells => `${cells[0]}: ${cells[3]}`)).toEqual(['a: not known yet', 'b: node', 'b: 50 more, not listed', 'c: 3 programs, not listed']);
  });

  it('names the CF when there are several, and says what is missing of each', async () => {
    const give: Record<string, () => unknown> = {
      a: () => ({ ...list(droplet('shop')), total: 612 }),
      b: () => { throw new HostError(404, null, 'unknown path', false); },
      c: () => { throw new HostError(502, 'unreachable', 'no'); },
    };
    const p = await open(call => give[call.id](), ['a', 'b', 'c'].map(foundation));
    expect(p.headers()).toContain('cf');
    expect(p.rows()[0]).toContain('CF a');
    expect(p.texts('[data-test="coverage-alert"]')).toEqual([
      'CF c: unreachable', 'CF b: its scanner cannot list these programs yet, it has to be updated', 'CF a: the first 1 of 612 droplets are listed',
    ]);
  });

  it('asks again for the CFs that failed, whether some answered or none', async () => {
    let down = ['a', 'b'];
    const p = await open(call => {
      if (down.includes(call.id)) {
        throw new HostError(502, 'unreachable', 'no');
      }
      return list(droplet(call.id));
    }, ['a', 'b'].map(foundation));
    expect(p.texts('app-signal-list').join()).toContain('The programs could not be read');
    expect(p.texts('app-signal-list').join()).not.toContain('vulnerabilities');
    down = ['b'];
    await p.click('[data-test="empty-error-retry"]');
    expect(p.rows().map(cells => cells[0])).toEqual(['a']);
    down = [];
    await p.click('[data-test="listing-retry"]');
    expect(p.rows().map(cells => cells[0])).toEqual(['a', 'b']);
    expect(p.all('[data-test="listing-retry"]')).toEqual([]);
    expect(document.activeElement?.tagName).toBe('H1');
  });

  it('limits "none" to the CFs whose scanner has the list', async () => {
    const p = await open(call => {
      if (call.id === 'b') {
        throw new HostError(404, null, 'unknown path', false);
      }
      return list();
    }, ['a', 'b'].map(foundation));
    expect(p.texts('app-signal-list').join()).toContain('in the running droplets of the apps you can see in the Cloud Foundry endpoints that could be read');
  });

  it('says when there are none, and only when the scanners answered', async () => {
    expect((await open(() => list())).texts('app-signal-list').join()).toContain('No programs that could not be read, in the running droplets of the apps you can see');
    TestBed.resetTestingModule();
    const old = await open(() => { throw new HostError(404, null, 'unknown path', false); });
    expect(old.texts('[data-test="coverage-alert"]')).toHaveLength(1);
    expect(old.all('app-signal-list')).toEqual([]);
    TestBed.resetTestingModule();
    expect((await open(() => list(), [])).texts('[data-test="no-scanner"]')).toHaveLength(1);
  });

  it('can be asked again when the endpoints could not be listed', async () => {
    const host = new FakeHost(() => list(droplet('shop')), { served: [foundation('a')], unserved: 0 });
    const listed = host.foundations.bind(host);
    host.foundations = async () => { throw new Error('gone'); };
    const p = await open(() => null, [], host);
    expect(p.texts('[data-test="load-error"]')[0]).toContain('could not be listed: gone');
    host.foundations = listed;
    await p.click('[data-test="listing-retry"]');
    expect(p.rows()).toHaveLength(1);
    expect(document.activeElement?.tagName).toBe('H1');
  });
});
