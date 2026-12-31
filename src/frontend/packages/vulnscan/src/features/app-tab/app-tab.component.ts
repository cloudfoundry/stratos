import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, resource, signal, untracked, viewChild } from '@angular/core';
import { APP_GUID, CF_GUID, StratosTab, StratosTabType } from '@stratosui/core';
import { Filters, Foundation } from '@stratosui/vulnscan-core';

import { ByAppViewComponent } from '../vulnerabilities/by-app-view.component';
import { isAbort, unreadLine } from '../vulnerabilities/coverage';
import { currentCounts, knownCounts } from '../vulnerabilities/current-droplets';
import { NO_FILTERS } from '../vulnerabilities/filters';
import { severityCounts } from '../vulnerabilities/lists';
import { AppDroplet, HistoryResult, UNSEEN, VulnscanApps, appHidden, failureLine } from './app-scan.service';

/** The app's findings over the droplets it runs, by severity and as a list, its droplets and its history. */
@StratosTab({
  type: StratosTabType.Application,
  label: 'Vulnerabilities',
  link: 'vulnerabilities',
  icon: 'security',
  hidden: appHidden,
})
@Component({
  selector: 'app-vulnscan-app-tab',
  standalone: true,
  imports: [DatePipe, ByAppViewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-tab.component.html',
})
export class AppTabComponent {
  private readonly apps = inject(VulnscanApps);
  private readonly cfGuid = inject(CF_GUID);
  private readonly appGuid = inject(APP_GUID);

  protected readonly unseen = UNSEEN;
  protected readonly noticeClass = 'mt-1 rounded border border-warning-400 bg-warning-50 px-3 py-2 text-sm dark:border-warning-600 dark:bg-warning-900/40';
  private readonly scanRes = resource({
    loader: ({ abortSignal }) => this.apps.load(this.cfGuid, this.appGuid, abortSignal),
  });
  readonly scan = computed(() => (this.scanRes.hasValue() ? this.scanRes.value() : undefined));

  readonly counts = computed(() => {
    const s = this.scan();
    return s?.state === 'ok' ? currentCounts(s.app.running) : '';
  });

  // One of each while the tab is open: the list reads again when they change.
  protected readonly foundations = computed(() => {
    const s = this.scan();
    return s?.state === 'ok' ? [s.foundation] : [];
  });
  protected readonly filters: Filters = { ...NO_FILTERS, apps: { but: false, values: [{ foundation: this.cfGuid, value: this.appGuid }] } };

  // On its own: the rest of the tab does not wait for it, nor fail with it.
  private readonly unreadRes = resource({
    params: () => {
      const s = this.scan();
      return s?.state === 'ok' && s.app.running.length > 0 ? s.foundation : undefined;
    },
    loader: ({ params, abortSignal }) => this.apps.unread(params, abortSignal),
  });
  readonly unreadPrograms = computed(() => {
    const [s, answer] = [this.scan(), this.unreadRes.hasValue() ? this.unreadRes.value() : undefined];
    if (s?.state !== 'ok' || !answer) {
      return '';
    }
    const n = s.app.running.filter(d => answer.droplets.some(u => u.droplet_guid === d.droplet_guid)).length;
    return n > 0 ? unreadLine(s.app.name, n, 'current droplet') : '';
  });

  readonly history = signal<HistoryResult[]>([]);
  readonly next = signal('');
  readonly historyLoading = signal(false);
  readonly historyLine = signal('');
  private readonly results = viewChild<ElementRef<HTMLElement>>('results');
  private readonly more = viewChild<ElementRef<HTMLElement>>('more');
  private readonly aborts = new Set<AbortController>();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.aborts.forEach(c => c.abort()));
    // The first page of the history, once the scan says the app is visible.
    effect(() => {
      const s = this.scan();
      if (s?.state === 'ok') {
        untracked(() => void this.readHistory(s.foundation, ''));
      }
    });
  }

  moreHistory(): void {
    const s = this.scan();
    if (s?.state === 'ok' && this.next() && !this.historyLoading()) {
      void this.readHistory(s.foundation, this.next());
    }
  }

  droplet(d: AppDroplet): string {
    const parts = [d.scan_state, knownCounts([d])];
    if (d.scan_reason) {
      parts.splice(1, 0, d.scan_reason);
    }
    return parts.join(', ');
  }

  result(r: HistoryResult): string {
    return `${r.findings} ${r.findings === 1 ? 'finding' : 'findings'}: ${severityCounts(r.by_severity)}`;
  }

  private async readHistory(foundation: Foundation, cursor: string): Promise<void> {
    const controller = new AbortController();
    this.aborts.add(controller);
    this.historyLoading.set(true);
    this.historyLine.set('');
    try {
      const page = await this.apps.history(foundation, this.appGuid, cursor, controller.signal);
      this.history.update(have => (cursor ? [...have, ...page.results] : page.results));
      // The button goes after the last page: focus on it moves to the list
      // instead of being lost (WCAG 2.4.3).
      if (!page.next_cursor && document.activeElement === this.more()?.nativeElement) {
        this.results()?.nativeElement.focus();
      }
      this.next.set(page.next_cursor);
    } catch (error) {
      if (!isAbort(error) && !controller.signal.aborted) {
        // The CF has given the results above.
        this.historyLine.set(failureLine(foundation, error, 'its history could not be read', true));
      }
    } finally {
      this.aborts.delete(controller);
      this.historyLoading.set(false);
    }
  }
}
