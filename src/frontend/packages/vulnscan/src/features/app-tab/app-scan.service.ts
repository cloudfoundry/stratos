import { Injectable, Injector, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { EndpointsService } from '@stratosui/core';
import { observeSignal } from '@stratosui/store';
import { App, Foundation, Foundations, History, HostError, ScannerPath, UnreadPrograms, VulnscanHost, listIn, loadUnread, whyMissing } from '@stratosui/vulnscan-core';
import { Observable, Subject, from, merge, of } from 'rxjs';
import { distinctUntilChanged, ignoreElements, map, switchMap, tap } from 'rxjs/operators';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { coverageLine, isAbort } from '../vulnerabilities/coverage';

/** What the scanner says of one app. */
export type AppScan =
  /** No scanner is registered, or none serves the app's CF. */
  | { state: 'hidden' }
  | { state: 'ok'; foundation: Foundation; app: App }
  /** The scanner has no app of this GUID that the viewer may see. */
  | { state: 'unseen' }
  | { state: 'failed'; line: string };

/** What the tab and the card say of an unseen app. */
export const UNSEEN = 'The scanner has no results for this app that you may see';

/** A droplet of the app's answer. */
export type AppDroplet = App['running'][number];

/** One result of the app's history. */
export type HistoryResult = History['results'][number];

/** The latest of several dates (ISO strings); undefined when there are none. */
export function newest(dates: (string | null | undefined)[]): string | undefined {
  return dates.filter((d): d is string => !!d).sort().at(-1);
}

/** Settles as the promise does, unless the signal aborts first. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * How long a listing of the foundations is shared, from its answer. Each
 * listing has the backend ask every scanner that was refused or could not
 * be reached once more, and one app's Summary needs the listing three
 * times: for the tab, for the card's place and for the card.
 */
const SHARED_MS = 10_000;

/**
 * How long one under way is joined. Nobody can cancel it, and a request
 * that was lost (the computer slept) can stay open long after.
 */
const JOINED_MS = 60_000;

interface Listing {
  /** Counts up: of two listings, the later one was asked later. */
  no: number;
  answer: Promise<Foundations>;
  /** Once it is answered or failed, and `known` is up to date with it. */
  settled: Promise<void>;
  /** SHARED_MS after that. */
  over: Promise<void>;
  /** When it is shared, or joined, no longer. */
  until: number;
}

/** What the app tab and card ask the scanner, through the host the pages use. */
@Injectable({ providedIn: 'root' })
export class VulnscanApps {
  private readonly host: VulnscanHost = inject(VULNSCAN_HOST);
  private readonly noScanner = inject(EndpointsService).noConnectedEndpointOfType('vulnscan');

  private last: Listing | undefined;
  /** The answer of the latest listing that has one: what every open tab and card goes by. */
  private known: { no: number; served: Foundation[] } | undefined;
  private readonly learned = new Subject<void>();

  /**
   * The listing asked before, while it is shared. An endpoint connected,
   * disconnected or registered since is not in it, so whoever builds on it
   * has to ask for another one in the end.
   */
  private shared(): Listing | undefined {
    return this.last && Date.now() < this.last.until ? this.last : undefined;
  }

  /**
   * Asks for the foundations. The request goes on when the caller that
   * began it leaves: others may wait for it, and the next view uses it.
   */
  private ask(): Listing {
    const no = (this.last?.no ?? 0) + 1;
    const answer = this.host.foundations(new AbortController().signal);
    const settled = answer.then(
      ({ served }) => {
        listing.until = Date.now() + SHARED_MS;
        // One that took so long that a later one was asked may come after it.
        if (no > (this.known?.no ?? 0)) {
          this.known = { no, served };
          this.learned.next();
        }
      },
      // A failure is not kept.
      () => {
        listing.until = 0;
      },
    );
    const over = settled.then(() => new Promise<void>(resolve => setTimeout(resolve, SHARED_MS)));
    const listing: Listing = { no, answer, settled, over, until: Date.now() + JOINED_MS };
    return (this.last = listing);
  }

  /** The listing that is shared, unless it is `outdated`, or else a new one. */
  private listing(outdated?: Listing): Listing {
    const shared = this.shared();
    return shared && shared !== outdated ? shared : this.ask();
  }

  /** The foundation of a CF endpoint when a scanner serves it, by any listing that is shared but `outdated`. */
  private async served(cfGuid: string, signal: AbortSignal, outdated?: Listing): Promise<Foundation | undefined> {
    signal.throwIfAborted();
    const listed = await unlessAborted(this.listing(outdated).answer, signal);
    return listed.served.find(f => f.id === cfGuid);
  }

  /**
   * True while the tab or card has no business here. A listing that fails
   * changes nothing, and hides them while none has been answered: the side
   * nav reads this stream without a catch, and an error would be thrown
   * into its change detection.
   *
   * Every open view looks once more when the listing it began with is
   * shared no longer; the first to do so asks for all of them. Each goes
   * by the latest answer, whoever asked, so the tab and the card always
   * agree.
   */
  hidden$(cfGuid: string, injector: Injector): Observable<boolean> {
    return observeSignal(this.noScanner, injector).pipe(
      switchMap(none => {
        if (none) {
          return of(true);
        }
        const first = this.listing();
        const again = from(first.over).pipe(tap(() => this.listing(first)), ignoreElements());
        return merge(from(first.settled), this.learned, again).pipe(
          map(() => !this.known?.served.some(f => f.id === cfGuid)),
        );
      }),
      distinctUntilChanged(),
    );
  }

  /** The app's scan, or why there is none to show. */
  async load(cfGuid: string, appGuid: string, signal: AbortSignal): Promise<AppScan> {
    if (this.noScanner()) {
      return { state: 'hidden' };
    }
    let foundation: Foundation | undefined;
    try {
      const before = this.shared();
      foundation = await this.served(cfGuid, signal);
      if (!foundation && before) {
        foundation = await this.served(cfGuid, signal, before);
      }
    } catch (error) {
      return this.failure(error, signal);
    }
    if (!foundation) {
      return { state: 'hidden' };
    }
    try {
      const path: ScannerPath = `/v1/apps/${encodeURIComponent(appGuid)}?cf=${encodeURIComponent(foundation.apiUrl)}`;
      const app = await this.host.call<App | null>(foundation.id, 'GET', path, null, signal);
      listIn(app?.running, 'running droplets');
      listIn(app?.deployable, 'deployable droplets');
      return { state: 'ok', foundation, app: app! };
    } catch (error) {
      return this.failure(error, signal, foundation);
    }
  }

  /** One page of the app's history; `cursor` is the previous page's `next_cursor`. */
  async history(foundation: Foundation, appGuid: string, cursor: string, signal: AbortSignal): Promise<History> {
    const query = new URLSearchParams({ cf: foundation.apiUrl });
    if (cursor) {
      query.set('cursor', cursor);
    }
    const page = await this.host.call<History | null>(foundation.id, 'GET', `/v1/apps/${encodeURIComponent(appGuid)}/history?${query}`, null, signal);
    listIn(page?.results, 'results');
    return page!;
  }

  /** The droplets of the CF's running apps with a program whose version could not be read; undefined when the scanner does not say. */
  async unread(foundation: Foundation, signal: AbortSignal): Promise<UnreadPrograms | undefined> {
    const { outcomes } = await loadUnread(this.host, [foundation], signal);
    return outcomes.flatMap(o => (o.ok ? [o.value] : []))[0];
  }

  private failure(error: unknown, signal: AbortSignal, foundation?: Foundation): AppScan {
    if (isAbort(error) || signal.aborted) {
      throw error;
    }
    if (error instanceof HostError && error.status === 404 && !error.coverage) {
      return { state: 'unseen' };
    }
    if (foundation) {
      return { state: 'failed', line: failureLine(foundation, error, 'its results for this app could not be read') };
    }
    return { state: 'failed', line: `The Cloud Foundry endpoints with a scanner could not be listed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * One line saying why a CF gave no answer, worded as the Vulnerabilities
 * page words it (coverageLine). One that has `answered` another question
 * of the same page gave a part: the line then always names what is
 * missing.
 */
export function failureLine(foundation: Foundation, error: unknown, lacking: string, answered = false): string {
  const message = error instanceof Error ? error.message : String(error);
  return coverageLine({ foundation, ok: false, coverage: whyMissing(error), message, ...(answered ? { partial: true } : {}) }, lacking, answered);
}

/** The tab's and the card's gate: true when the app's CF has no scanner to ask. */
export function appHidden(route: ActivatedRoute): Observable<boolean> {
  const cfGuid = route.snapshot.params['endpointId'] || window.location.pathname.split('/')[2];
  return inject(VulnscanApps).hidden$(cfGuid, inject(Injector));
}
