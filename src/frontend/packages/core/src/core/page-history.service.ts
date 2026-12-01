import { Injectable, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationCancellationCode, NavigationEnd, NavigationStart, Router, TitleStrategy } from '@angular/router';

export interface VisitedPage {
  url: string;
  // The page's title as the browser tab shows it, without the brand.
  title: string;
}

// Pages reached from the page header (the user menu and Notifications).
// They work like a dialog over the page the user was on.
const HEADER_PAGES = ['/about', '/user-profile', '/api-keys', '/events'];

export function isHeaderPage(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  return HEADER_PAGES.some(page => path === page || path.startsWith(page + '/'));
}

interface HistoryEntry extends VisitedPage {
  // Written into the browser's history entry, so a move back or forward, or
  // a reload, finds the entry again. The router keeps other fields of the
  // history state it does not own when it writes its own.
  key: string;
}

interface StoredHistory {
  entries: HistoryEntry[];
  at: number;
}

const STATE_KEY = 'stratosPageKey';
// Per tab: survives a reload, goes when the tab closes.
const STORAGE_KEY = 'stratos-page-history';
// simplification: the oldest pages drop off past this many.
const MAX_ENTRIES = 100;

const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * The console pages of this browser tab, in the browser's history order, and
 * where the user is in them. Kept in session storage, so a reload keeps them.
 */
@Injectable({ providedIn: 'root' })
export class PageHistoryService {
  private router = inject(Router);
  private titles = inject(TitleStrategy);
  private location = inject(Location);

  private readonly entries = signal<HistoryEntry[]>([]);
  private readonly at = signal(-1);

  // The page shown.
  readonly current = computed<VisitedPage | null>(() => this.page(this.at()));

  // The page the browser's Back would open, while it is a console page.
  readonly previous = computed<VisitedPage | null>(() => this.page(this.at() - 1));

  // The last page at or before this one outside the header pages: where
  // closing a header page returns to.
  private readonly returnAt = computed(() => {
    const entries = this.entries();
    let i = this.at();
    while (i >= 0 && isHeaderPage(entries[i].url)) {
      i--;
    }
    return i;
  });
  readonly returnPage = computed<VisitedPage | null>(() => this.page(this.returnAt()));

  constructor() {
    this.restore();
    // Created after the first page loaded: start from that page.
    const loaded = this.router.lastSuccessfulNavigation();
    if (loaded) {
      this.record(this.router.url, false);
    }
    // A move back or forward brings the entry's key with it. Read it as the
    // move starts and keep it through a guard's redirect: the redirect is a
    // new navigation, and it rewrites the entry's history state without the
    // key (the Cloud Foundry pages' guards do this after a reload).
    let movedTo: string | undefined;
    let redirected = false;
    this.router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationStart) {
        movedTo = event.navigationTrigger === 'popstate' ? this.stampedKey() : redirected ? movedTo : undefined;
        redirected = false;
      } else if (event instanceof NavigationCancel) {
        redirected = event.code === NavigationCancellationCode.Redirect;
      } else if (event instanceof NavigationEnd) {
        const extras = this.router.currentNavigation()?.extras;
        if (!extras?.skipLocationChange) {
          this.record(event.urlAfterRedirects, !!extras?.replaceUrl, movedTo);
        }
        movedTo = undefined;
      }
    });
  }

  // Close a header page as a dialog closes: go back in the tab to the page
  // the user was on, so the header pages leave the history. With no such
  // page (the tab opened on a header page), Home takes this page's place.
  close() {
    const back = this.returnAt() - this.at();
    if (this.returnAt() >= 0 && back < 0) {
      this.location.historyGo(back);
    } else {
      void this.router.navigateByUrl('/home', { replaceUrl: true });
    }
  }

  private page(i: number): VisitedPage | null {
    const entry = this.entries()[i];
    return entry ? { url: entry.url, title: entry.title } : null;
  }

  private stampedKey(): string | undefined {
    const key = (this.location.getState() as Record<string, unknown> | null)?.[STATE_KEY];
    return typeof key === 'string' ? key : undefined;
  }

  private record(url: string, replaceUrl: boolean, movedTo?: string) {
    const page: VisitedPage = {
      url,
      title: this.titles.buildTitle(this.router.routerState.snapshot) ?? '',
    };
    const entries = this.entries();
    const at = this.at();
    const here = entries[at];
    const stamped = movedTo ?? this.stampedKey();
    const found = stamped ? entries.findIndex(entry => entry.key === stamped) : -1;

    let key: string;
    if (found >= 0) {
      // Back, forward or a reload: the browser is on an entry we know.
      key = stamped!;
      this.entries.set(entries.map((entry, i) => i === found ? { ...page, key } : entry));
      this.at.set(found);
    } else if (here && (replaceUrl || here.url === page.url)) {
      key = here.key;
      this.entries.set(entries.map((entry, i) => i === at ? { ...page, key } : entry));
    } else {
      key = newKey();
      const next = [...entries.slice(0, at + 1), { ...page, key }];
      const drop = Math.max(0, next.length - MAX_ENTRIES);
      this.entries.set(next.slice(drop));
      this.at.set(at + 1 - drop);
    }
    if (this.stampedKey() !== key) {
      this.location.replaceState(this.location.path(true), '', { ...(this.location.getState() as object ?? {}), [STATE_KEY]: key });
    }
    this.store();
  }

  private restore() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as StoredHistory | null;
      if (stored && Array.isArray(stored.entries) && Number.isInteger(stored.at)
        && stored.entries.every(e => typeof e?.url === 'string' && typeof e?.key === 'string')) {
        this.entries.set(stored.entries);
        this.at.set(Math.min(stored.at, stored.entries.length - 1));
      }
    } catch {
      // No storage (private window, blocked): start from this page.
    }
  }

  private store() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ entries: this.entries(), at: this.at() }));
    } catch {
      // No storage: the pages last until a reload.
    }
  }
}
