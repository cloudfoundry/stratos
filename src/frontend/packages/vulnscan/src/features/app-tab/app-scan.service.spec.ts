import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EndpointsService } from '@stratosui/core';
import { Foundation, Foundations, HostError } from '@stratosui/vulnscan-core';
import { Subscription } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeHost, foundation } from '../../../../vulnscan-core/testing/fake-host';
import { endpointsWith, scannedApp } from '../../../testing/app-fixtures';
import { VULNSCAN_HOST } from '../../vulnscan-host';
import { VulnscanApps } from './app-scan.service';

/** A host that answers each listing as the spec says at that time. */
class Host extends FakeHost {
  readonly listings: AbortSignal[] = [];

  constructor(public list: () => Foundation[] | Promise<Foundation[]>) {
    super(() => scannedApp());
  }

  override async foundations(signal: AbortSignal): Promise<Foundations> {
    this.listings.push(signal);
    return { served: await this.list(), unserved: 0 };
  }
}

const signal = () => new AbortController().signal;

describe('the listing the app tab and card share', () => {
  let host: Host;
  let apps: VulnscanApps;
  let subs: Subscription[];

  beforeEach(() => {
    vi.useFakeTimers();
    subs = [];
    host = new Host(() => [foundation('a')]);
    TestBed.configureTestingModule({
      providers: [
        { provide: VULNSCAN_HOST, useFactory: () => host },
        { provide: EndpointsService, useValue: endpointsWith(true) },
      ],
    });
    apps = TestBed.inject(VulnscanApps);
  });

  afterEach(() => {
    subs.forEach(s => s.unsubscribe());
    vi.useRealTimers();
  });

  /** Every value `hidden$` gives for CF a from now on. */
  function watch(): { seen: boolean[]; leave: () => void } {
    const seen: boolean[] = [];
    const sub = apps.hidden$('a', TestBed.inject(Injector)).subscribe(v => seen.push(v));
    subs.push(sub);
    TestBed.tick();
    return { seen, leave: () => sub.unsubscribe() };
  }

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('is asked for once by the tab, the place of the card and the card', async () => {
    const [tab, place] = [watch(), watch()];
    await pass(0);
    expect([tab.seen, place.seen]).toEqual([[false], [false]]);

    expect(await apps.load('a', 'app-1', signal())).toMatchObject({ state: 'ok' });
    expect(host.listings).toHaveLength(1);
  });

  it('goes on for the others when the caller that began it leaves', async () => {
    let answer = (_fs: Foundation[]) => {};
    host.list = () => new Promise(resolve => (answer = resolve));
    const first = watch();
    const second = watch();
    const leaving = new AbortController();
    const load = apps.load('a', 'app-1', leaving.signal);
    const left = expect(load).rejects.toMatchObject({ name: 'AbortError' });

    first.leave();
    leaving.abort();
    await left;
    expect(host.listings.map(s => s.aborted)).toEqual([false]);

    answer([foundation('a')]);
    await pass(0);
    expect(first.seen).toEqual([]);
    expect(second.seen).toEqual([false]);
    expect(host.listings).toHaveLength(1);
  });

  it('is not kept when it fails', async () => {
    host.list = () => Promise.reject(new HostError(502, null, 'down'));
    expect(await apps.load('a', 'app-1', signal())).toMatchObject({ state: 'failed' });

    host.list = () => [foundation('a')];
    expect(await apps.load('a', 'app-1', signal())).toMatchObject({ state: 'ok' });
    expect(host.listings).toHaveLength(2);
  });

  it('is asked for again ten seconds after its answer', async () => {
    await apps.load('a', 'app-1', signal());
    await pass(9_999);
    await apps.load('a', 'app-1', signal());
    expect(host.listings).toHaveLength(1);

    await pass(1);
    await apps.load('a', 'app-1', signal());
    expect(host.listings).toHaveLength(2);
  });

  it.each([
    ['connected', [], [foundation('a')], [true, false]],
    ['disconnected', [foundation('a')], [], [false, true]],
  ])('shows a Cloud Foundry %s since it was asked within ten seconds', async (_name, before, after, seen) => {
    host.list = () => before;
    watch().leave();
    await pass(5_000);
    host.list = () => after;

    const [tab, place] = [watch(), watch()];
    await pass(0);
    expect(tab.seen).toEqual(seen.slice(0, 1));
    // When the listing they joined runs out, not ten seconds after they did.
    await pass(4_999);
    expect(host.listings).toHaveLength(1);
    await pass(1);
    expect([tab.seen, place.seen]).toEqual([seen, seen]);

    // Once is enough: that listing was asked for after the view opened.
    await pass(60_000);
    expect(host.listings).toHaveLength(2);
  });

  it('is looked at once more by the view that asked for it too, and they share that one', async () => {
    const [tab, place] = [watch(), watch()];
    await pass(0);
    host.list = () => [];

    await pass(9_999);
    expect(host.listings).toHaveLength(1);
    await pass(1);
    expect([tab.seen, place.seen]).toEqual([[false, true], [false, true]]);
    await pass(60_000);
    expect(host.listings).toHaveLength(2);
  });

  it('shows the tab and the card again when it failed once', async () => {
    host.list = () => Promise.reject(new HostError(502, null, 'down'));
    const [tab, place] = [watch(), watch()];
    await pass(0);
    expect([tab.seen, place.seen]).toEqual([[true], [true]]);

    host.list = () => [foundation('a')];
    await pass(10_000);
    expect([tab.seen, place.seen]).toEqual([[true, false], [true, false]]);
    expect(host.listings).toHaveLength(2);
  });

  // The tab stays open while the person goes to the Summary and back.
  it('tells the views opened before what a later one finds', async () => {
    const tab = watch();
    await pass(60_000);
    expect(host.listings).toHaveLength(2);

    host.list = () => [];
    const place = watch();
    await pass(0);
    expect([tab.seen, place.seen]).toEqual([[false, true], [true]]);
  });

  it('leaves a later view with what the others show when it fails', async () => {
    const tab = watch();
    await pass(60_000);
    host.list = () => Promise.reject(new HostError(502, null, 'down'));
    const place = watch();
    await pass(0);
    expect([tab.seen, place.seen]).toEqual([[false], [false]]);
  });

  it('is joined for a minute at most while it is under way, and an old answer changes nothing', async () => {
    const asks: ((fs: Foundation[]) => void)[] = [];
    host.list = () => new Promise(resolve => asks.push(resolve));
    const first = watch();
    await pass(59_999);
    const second = watch();
    expect(asks).toHaveLength(1);
    await pass(1);
    const third = watch();
    expect(asks).toHaveLength(2);

    asks[1]([foundation('a')]);
    await pass(0);
    expect([first.seen, second.seen, third.seen]).toEqual([[false], [false], [false]]);
    asks[0]([]);
    await pass(0);
    expect([first.seen, second.seen, third.seen]).toEqual([[false], [false], [false]]);
  });

  it('is another one the second time, also when the clock was set back', async () => {
    await apps.load('a', 'app-1', signal());
    const tab = watch();
    host.list = () => [];
    vi.setSystemTime(Date.now() - 1_000);

    await pass(10_000);
    expect(tab.seen).toEqual([false, true]);
  });

  it('keeps what it said when asking again fails', async () => {
    await apps.load('a', 'app-1', signal());
    const tab = watch();
    await pass(0);
    host.list = () => Promise.reject(new HostError(502, null, 'down'));

    await pass(10_000);
    expect(host.listings).toHaveLength(2);
    expect(tab.seen).toEqual([false]);
  });

  it('is not asked for again once the view is left', async () => {
    await apps.load('a', 'app-1', signal());
    const tab = watch();
    await pass(0);
    tab.leave();

    await pass(60_000);
    expect(host.listings).toHaveLength(1);

    // Nor when that view had asked for it itself.
    const alone = watch();
    await pass(0);
    expect(host.listings).toHaveLength(2);
    alone.leave();
    await pass(60_000);
    expect(host.listings).toHaveLength(2);
  });

  // The tab's page says so for good when no scanner serves the CF.
  it('is asked for again at once when the app\'s page finds its CF missing', async () => {
    host.list = () => [];
    expect(await apps.load('a', 'app-1', signal())).toEqual({ state: 'hidden' });
    expect(host.listings).toHaveLength(1);

    host.list = () => [foundation('a')];
    expect(await apps.load('a', 'app-1', signal())).toMatchObject({ state: 'ok' });
    expect(host.listings).toHaveLength(2);
  });
});
