import { Injectable, Signal, computed, signal } from '@angular/core';

/**
 * UI dashboard preferences. Replaces the @stratosui/store `dashboard`
 * slice (effects + reducer + actions + selectors). Persists to
 * localStorage under the legacy per-user key (`stratos-<username>`)
 * managed by `LocalStorageService.localStorageToStore`, which now calls
 * {@link hydrateFromStorage} on `SESSION_VERIFIED` instead of dispatching
 * `HydrateDashboardStateAction`.
 *
 * On the write path the legacy `ngrx-store-localstorage` metaReducer is
 * gone for this slice; `update()` writes the latest state to localStorage
 * after every mutation, but only after hydration (so user prefs aren't
 * clobbered by defaults before SESSION_VERIFIED fires).
 */
export interface DashboardState {
  timeoutSession: boolean;
  pollingEnabled: boolean;
  sidenavOpen: boolean;
  /**
   * Measured from the viewport, not chosen by the user. Owned by the
   * breakpoint observer in `DashboardBaseComponent`: never persisted, and
   * left untouched by hydration. A user-settable layout preference would be
   * a new field, not a reuse of these two.
   */
  isMobile: boolean;
  /** @see isMobile — viewport-derived, not persisted. */
  isMobileNavOpen: boolean;
  sideNavPinned: boolean;
  /** @deprecated Theme mode now managed by StratosBrandingService via localStorage */
  themeKey: string | null;
  headerEventMinimized: boolean;
  gravatarEnabled: boolean;
  homeLayout: number;
  homeShowAllEndpoints: boolean | null;
  /** Lines a log viewer keeps before dropping the oldest; read through {@link clampLogViewerLines}. */
  logViewerMaxLines: number;
  /**
   * Org and space filters match by name across Cloud Foundries instead of
   * by guid, while CF is set to All. For foundations that mirror each
   * other (sandbox, qa, prod) with the same org and space names.
   */
  matchOrgSpaceByName: boolean;
}

export const LOG_VIEWER_MIN_LINES = 100;
export const LOG_VIEWER_MAX_LINES = 10_000;
export const LOG_VIEWER_DEFAULT_LINES = 1000;

/**
 * The one place the log viewer window is bounded. The floor keeps enough
 * context on screen; the ceiling keeps the number of rendered lines, and so
 * the page's memory, bounded. Anything that is not a number reads as the
 * default.
 */
export function clampLogViewerLines(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return LOG_VIEWER_DEFAULT_LINES;
  }
  return Math.min(LOG_VIEWER_MAX_LINES, Math.max(LOG_VIEWER_MIN_LINES, Math.round(value)));
}

export const defaultDashboardState: DashboardState = {
  timeoutSession: true,
  pollingEnabled: true,
  sidenavOpen: true,
  isMobile: false,
  isMobileNavOpen: false,
  sideNavPinned: true,
  themeKey: null,
  headerEventMinimized: false,
  gravatarEnabled: false,
  homeLayout: 0,
  homeShowAllEndpoints: null,
  logViewerMaxLines: LOG_VIEWER_DEFAULT_LINES,
  matchOrgSpaceByName: false,
};

@Injectable({ providedIn: 'root' })
export class DashboardDataService {
  private readonly _state = signal<DashboardState>({ ...defaultDashboardState });
  private hydrated = false;
  private storageKey: string | null = null;

  readonly state: Signal<DashboardState> = this._state.asReadonly();

  readonly timeoutSession: Signal<boolean> = computed(() => !!this._state().timeoutSession);
  readonly pollingEnabled: Signal<boolean> = computed(() => !!this._state().pollingEnabled);
  readonly sidenavOpen: Signal<boolean> = computed(() => !!this._state().sidenavOpen);
  readonly isMobile: Signal<boolean> = computed(() => !!this._state().isMobile);
  readonly isMobileNavOpen: Signal<boolean> = computed(() => !!this._state().isMobileNavOpen);
  readonly sideNavPinned: Signal<boolean> = computed(() => !!this._state().sideNavPinned);
  readonly headerEventMinimized: Signal<boolean> = computed(() => !!this._state().headerEventMinimized);
  readonly gravatarEnabled: Signal<boolean> = computed(() => !!this._state().gravatarEnabled);
  readonly homeLayout: Signal<number> = computed(() => this._state().homeLayout ?? 0);
  readonly homeShowAllEndpoints: Signal<boolean | null> = computed(() => {
    const v = this._state().homeShowAllEndpoints;
    return v === undefined ? null : v;
  });
  readonly logViewerMaxLines: Signal<number> = computed(() => clampLogViewerLines(this._state().logViewerMaxLines));
  readonly matchOrgSpaceByName: Signal<boolean> = computed(() => !!this._state().matchOrgSpaceByName);

  /**
   * Called from `LocalStorageService.localStorageToStore` once the user
   * is known. Reads the user-keyed dashboard prefs from localStorage and
   * merges them onto the defaults. Subsequent mutations write through.
   */
  hydrateFromStorage(storageKey: string, raw: string | null): void {
    this.storageKey = storageKey;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<DashboardState>;
        // Viewport fields are measured, not remembered.
        // The breakpoint observer has already run by the time prefs arrive,
        // so the live values win over whatever storage happens to hold.
        const { isMobile, isMobileNavOpen } = this._state();
        this._state.set({ ...defaultDashboardState, ...parsed, isMobile, isMobileNavOpen });
      } catch {
        // Ignore malformed prefs — keep defaults.
      }
    }
    this.hydrated = true;
  }

  toggleSideNav(): void {
    this.update(s =>
      s.isMobile
        ? { ...s, isMobileNavOpen: !s.isMobileNavOpen }
        : { ...s, sidenavOpen: !s.sidenavOpen }
    );
  }

  openSideNav(): void {
    this.update(s =>
      s.isMobile ? { ...s, isMobileNavOpen: true } : { ...s, sidenavOpen: true }
    );
  }

  closeSideNav(): void {
    this.update(s =>
      s.isMobile ? { ...s, isMobileNavOpen: false } : { ...s, sidenavOpen: false }
    );
  }

  enableMobileNav(): void {
    this.update(s => ({ ...s, isMobile: true, isMobileNavOpen: false }));
  }

  disableMobileNav(): void {
    this.update(s => ({ ...s, isMobile: false, isMobileNavOpen: false }));
  }

  setSessionTimeout(value: boolean): void {
    this.update(s => ({ ...s, timeoutSession: value }));
  }

  setPollingEnabled(value: boolean): void {
    this.update(s => ({ ...s, pollingEnabled: value }));
  }

  setGravatarEnabled(value: boolean): void {
    this.update(s => ({ ...s, gravatarEnabled: value }));
  }

  setHomeLayout(id: number): void {
    this.update(s => ({ ...s, homeLayout: id }));
  }

  setHomeShowAllEndpoints(value: boolean | null): void {
    this.update(s => ({ ...s, homeShowAllEndpoints: value }));
  }

  setLogViewerMaxLines(value: number): void {
    this.update(s => ({ ...s, logViewerMaxLines: clampLogViewerLines(value) }));
  }

  setMatchOrgSpaceByName(value: boolean): void {
    this.update(s => ({ ...s, matchOrgSpaceByName: value }));
  }

  setHeaderEventMinimized(value: boolean): void {
    this.update(s => ({ ...s, headerEventMinimized: value }));
  }

  setSideNavPinned(value: boolean): void {
    this.update(s => ({ ...s, sideNavPinned: value }));
  }

  /** Generic key/value setter — replaces SetDashboardStateValueAction. */
  setValue<K extends keyof DashboardState>(key: K, value: DashboardState[K]): void {
    if (!Object.hasOwn(defaultDashboardState, key)) {
      console.warn(`DashboardDataService.setValue: Unknown property ${String(key)}`);
      return;
    }
    this.update(s => ({ ...s, [key]: value }));
  }

  private update(fn: (s: DashboardState) => DashboardState): void {
    const next = fn(this._state());
    this._state.set(next);
    if (this.hydrated && this.storageKey) {
      try {
        const { isMobile, isMobileNavOpen, ...persisted } = next;
        localStorage.setItem(this.storageKey, JSON.stringify(persisted));
      } catch {
        // Quota / disabled storage — non-fatal.
      }
    }
  }
}
