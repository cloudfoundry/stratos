import { Injectable, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationCancel, NavigationCancellationCode, NavigationEnd, NavigationStart, Router, TitleStrategy } from '@angular/router';

export interface VisitedPage {
  url: string;
  // The page's title as the browser tab shows it, without the brand.
  title: string;
}

// Pages reached from the page header (the user menu and Notifications), and
// Diagnostics, reached from About. Each works like a dialog: stacked over
// the page or dialog it was opened from, and closed back to it. The pages
// under one root are one dialog. Longest root first.
const DIALOGS = ['/about/diagnostics', '/about', '/user-profile', '/api-keys', '/events'];

function dialogOf(url: string): string | undefined {
  const path = url.split(/[?#]/)[0];
  return DIALOGS.find(root => path === root || path.startsWith(root + '/'));
}

export function isHeaderPage(url: string): boolean {
  return dialogOf(url) !== undefined;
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

  // Where closing this dialog returns to: the entry under its pages, which
  // may be another dialog. On a page that is no dialog, the page itself.
  private readonly returnAt = computed(() => {
    const entries = this.entries();
    let i = this.at();
    const dialog = entries[i] && dialogOf(entries[i].url);
    while (dialog && i >= 0 && dialogOf(entries[i].url) === dialog) {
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
    // move starts and keep it when a guard stops the move and a new
    // navigation finishes it: a redirect, or the same address started again
    // (the extension routes guard does this the first time a section loads,
    // after a reload too). The new navigation rewrites the entry's history
    // state without the key.
    let movedTo: string | undefined;
    // After a stopped move: '*' for a redirect, else the address it was going to.
    let keepFor: string | undefined;
    this.router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationStart) {
        const finishes = keepFor === '*' || keepFor === event.url;
        movedTo = event.navigationTrigger === 'popstate' ? this.stampedKey() : finishes ? movedTo : undefined;
        keepFor = undefined;
      } else if (event instanceof NavigationCancel) {
        keepFor = event.code === NavigationCancellationCode.Redirect ? '*'
          : event.code === NavigationCancellationCode.SupersededByNewNavigation ? event.url : undefined;
      } else if (event instanceof NavigationEnd) {
        const extras = this.router.currentNavigation()?.extras;
        if (!extras?.skipLocationChange) {
          this.record(event.urlAfterRedirects, !!extras?.replaceUrl, movedTo);
        }
        movedTo = undefined;
      }
    });
  }

  // Close a dialog: go back in the tab to what is under it, so the dialog's
  // pages leave the history. With nothing under it (the tab opened on a
  // dialog), Home takes this page's place.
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
