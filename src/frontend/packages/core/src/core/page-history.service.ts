import { Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router, TitleStrategy } from '@angular/router';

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
  // Every navigation id the router has written into this history entry: a
  // move back or forward to an entry writes it again with a new id.
  ids: number[];
}

/**
 * The console pages of this browser tab, in the browser's history order, and
 * where the user is in them. Kept for the dashboard's life: a reload starts
 * again from the page it reloads.
 */
@Injectable({ providedIn: 'root' })
export class PageHistoryService {
  private router = inject(Router);
  private titles = inject(TitleStrategy);

  private readonly entries = signal<HistoryEntry[]>([]);
  private readonly at = signal(-1);
  private readonly lastOutsideHeaderPages = signal<VisitedPage | null>(null);

  // The page shown.
  readonly current = computed<VisitedPage | null>(() => {
    const entry = this.entries()[this.at()];
    return entry ? { url: entry.url, title: entry.title } : null;
  });

  // The page the browser's Back would open, while it is a console page.
  readonly previous = computed<VisitedPage | null>(() => {
    const entry = this.entries()[this.at() - 1];
    return entry ? { url: entry.url, title: entry.title } : null;
  });

  // The last page outside the header pages: where closing one returns to.
  readonly returnPage = this.lastOutsideHeaderPages.asReadonly();

  constructor() {
    // Created after the first page loaded: start from that page.
    const loaded = this.router.lastSuccessfulNavigation();
    if (loaded) {
      this.record(new NavigationEnd(loaded.id, this.router.url, this.router.url), undefined);
    }
    let restoredId: number | undefined;
    this.router.events.pipe(takeUntilDestroyed()).subscribe(event => {
      if (event instanceof NavigationStart) {
        restoredId = event.restoredState?.navigationId;
      } else if (event instanceof NavigationEnd) {
        this.record(event, restoredId);
      }
    });
  }

  private record(event: NavigationEnd, restoredId: number | undefined) {
    const extras = this.router.currentNavigation()?.extras;
    if (extras?.skipLocationChange) {
      return;
    }
    const page: VisitedPage = {
      url: event.urlAfterRedirects,
      title: this.titles.buildTitle(this.router.routerState.snapshot) ?? '',
    };
    const entries = this.entries();
    const at = this.at();
    const here = entries[at];

    if (restoredId !== undefined) {
      // Browser back or forward: move to that entry, or start again when it
      // is from before a reload.
      const found = entries.findIndex(entry => entry.ids.includes(restoredId!));
      if (found < 0) {
        this.entries.set([{ ...page, ids: [event.id] }]);
        this.at.set(0);
      } else {
        this.entries.set(entries.map((entry, i) => i === found ? { ...page, ids: [...entry.ids, event.id] } : entry));
        this.at.set(found);
      }
    } else if (here && (extras?.replaceUrl || here.url === page.url)) {
      this.entries.set(entries.map((entry, i) => i === at ? { ...page, ids: [...entry.ids, event.id] } : entry));
    } else {
      this.entries.set([...entries.slice(0, at + 1), { ...page, ids: [event.id] }]);
      this.at.set(at + 1);
    }

    if (!isHeaderPage(page.url)) {
      this.lastOutsideHeaderPages.set(page);
    }
  }
}
