import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { from, Observable } from 'rxjs';

import { AnsiColorizer, DashboardDataService, LogViewerComponent } from '@stratosui/core';
import { formatLogItem } from './log-message-format';
import type { LogItem } from './log-stream-tab.component';

/**
 * Reads an app's most recent log lines from log-cache, as many as the log
 * viewer keeps, into a separate read-only panel. It recovers lines that
 * scrolled out of the live view, which keeps its own contents.
 */
@Component({
  selector: 'app-recent-logs',
  templateUrl: './recent-logs.component.html',
  host: { class: 'flex flex-col shrink-0' },
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LogViewerComponent],
})
export class RecentLogsComponent {
  private http = inject(HttpClient);
  private dashboardData = inject(DashboardDataService);
  private colorizer = new AnsiColorizer();

  readonly cfGuid = input.required<string>();
  // Unknown until a first deploy has found its app
  readonly appGuid = input<string>();

  private readonly loadButton = viewChild.required<ElementRef<HTMLButtonElement>>('loadButton');

  readonly open = signal(false);
  readonly loading = signal(false);
  readonly logStream = signal<Observable<LogItem> | null>(null);
  readonly status = signal('');
  readonly error = signal('');

  readonly filter = (item: LogItem) => formatLogItem(item, this.colorizer);

  load() {
    // The button is aria-disabled while it loads, so it keeps focus and still gets clicks.
    if (this.loading()) {
      return;
    }
    const lines = this.dashboardData.logViewerMaxLines();
    this.open.set(true);
    this.loading.set(true);
    this.logStream.set(null);
    this.error.set('');
    this.status.set('Reading recent logs…');
    this.http.get<LogItem[]>(`/pp/v1/${this.cfGuid()}/apps/${this.appGuid()}/recent_logs`, { params: { lines } })
      .subscribe({
        next: items => {
          this.loading.set(false);
          this.status.set(items.length < lines
            ? `${items.length} lines: all that log-cache holds for this app.`
            : `The newest ${items.length} lines.`);
          this.logStream.set(from(items));
        },
        error: (err: HttpErrorResponse) => {
          this.loading.set(false);
          this.status.set('');
          this.error.set(`Could not read recent logs: ${err.error?.message || err.message}`);
        },
      });
  }

  close() {
    // Close leaves the page with the panel; focus goes back to what opened it.
    this.loadButton().nativeElement.focus();
    this.open.set(false);
    this.logStream.set(null);
    this.status.set('');
    this.error.set('');
  }
}
