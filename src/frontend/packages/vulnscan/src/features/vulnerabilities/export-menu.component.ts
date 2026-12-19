import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, PendingTasks, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { ExportFormat, Filters, Foundation, SEVERITIES, VulnscanHost, buildQuery, exportIsComplete, queriesFor, settle } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { MissingCf, coverageLine } from './coverage';
import { sameFilters } from './filters';
import { VULNSCAN_SAVE_FILE } from './save-file';

const FORMATS: { format: ExportFormat; label: string; dataTest: string; accept: 'text/csv' | 'application/x-ndjson' }[] = [
  { format: 'csv', label: 'CSV', dataTest: 'export-csv', accept: 'text/csv' },
  { format: 'ndjson', label: 'JSON lines', dataTest: 'export-ndjson', accept: 'application/x-ndjson' },
];

type Format = (typeof FORMATS)[number];

/** The file name for one CF's export: vulnscan-<CF name>-<UTC date>.<format>, or …-incomplete.<format>. */
export function exportName(cfName: string, at: Date, format: ExportFormat, complete: boolean): string {
  const name = cfName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'cf';
  return `vulnscan-${name}-${at.toISOString().slice(0, 10)}${complete ? '' : '-incomplete'}.${format}`;
}

/**
 * Exports the filtered findings of one CF, a row each, whichever view is
 * shown. One click gives one file, as browsers hold back, or ask about, a
 * second download: with several CFs each has its own buttons. An export
 * goes on when the filters change, and its lines then say that it is of
 * the earlier ones.
 */
@Component({
  selector: 'app-vulnscan-export-menu',
  standalone: true,
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-1' },
  template: `
    <div role="group" aria-labelledby="vulnscan-export-label" class="flex flex-wrap items-center gap-2">
      <span id="vulnscan-export-label" class="text-sm text-content-muted">{{ named() ? 'Export findings, one file per Cloud Foundry:' : 'Export findings:' }}</span>
      @if (named()) {
        <ul class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-content-text">
          @for (cf of choices(); track cf.id) {
            <li data-test="export-cf" class="flex items-center gap-2">
              {{ cf.name }}
              <ng-container *ngTemplateOutlet="buttons; context: { $implicit: cf }" />
            </li>
          }
          @for (m of missing(); track m.id) {
            <li data-test="export-cf">{{ m.name }}: no export</li>
          }
        </ul>
      } @else {
        <ng-container *ngTemplateOutlet="buttons; context: { $implicit: choices()[0] }" />
      }
    </div>
    @if (why(); as text) {
      <p id="vulnscan-export-why" data-test="export-why" class="text-sm text-content-text">{{ text }}</p>
    }
    @if (result(); as r) {
      <p data-test="export-result" [class]="'text-sm ' + (r.ok ? 'text-content-text' : 'text-danger-700 dark:text-danger-300')">{{ r.line }}</p>
    }

    <ng-template #buttons let-cf>
      @for (f of formats; track f.format) {
        <button type="button" class="btn btn-secondary" [attr.data-test]="f.dataTest"
                [attr.aria-label]="named() ? f.label + ', ' + cf.name : null"
                [attr.aria-disabled]="why() ? true : null" [attr.aria-describedby]="why() ? 'vulnscan-export-why' : null"
                (click)="export(cf, f)">{{ f.label }}</button>
      }
    </ng-template>
  `,
})
export class ExportMenuComponent {
  readonly foundations = input.required<Foundation[]>();
  readonly filters = input.required<Filters>();
  /** No kind of droplet is chosen, which the filters cannot say: they are then not those of any export. */
  readonly noDroplets = input(false);
  /** CFs the filters name that no scanner here answers for: no file for them. */
  readonly missing = input<MissingCf[]>([]);
  /** Why there is nothing to export; empty when there is. */
  readonly off = input('');
  /** What to say to a screen reader: an export started, or how it went. */
  readonly said = output<string>();

  protected readonly formats = FORMATS;

  /** The CFs the filters keep, whatever the severities: without one the buttons stay, turned off. */
  protected readonly choices = computed(() => queriesFor({ ...this.filters(), severities: [...SEVERITIES] }, this.foundations()).map(q => q.foundation));
  /** The buttons name their CF: they are not for all the filters ask for. */
  protected readonly named = computed(() => this.choices().length > 0 && this.choices().length + this.missing().length > 1);

  private readonly running = signal<{ line: string; filters: Filters } | undefined>(undefined);
  /** The visible reason why the buttons are off; empty when they are on. */
  protected readonly why = computed(() => {
    const running = this.running();
    return running ? this.of(running.filters, running.line) : this.off();
  });
  /** How the last export went, until the filters change. */
  protected readonly result = linkedSignal<unknown, { ok: boolean; line: string } | undefined>({
    source: () => ({ filters: this.filters(), noDroplets: this.noDroplets() }),
    computation: () => undefined,
  });

  private readonly host: VulnscanHost = inject(VULNSCAN_HOST);
  private readonly save = inject(VULNSCAN_SAVE_FILE);
  private readonly tasks = inject(PendingTasks);
  private readonly controller = new AbortController();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.controller.abort());
  }

  protected export(cf: Foundation | undefined, format: Format): void {
    if (!cf || this.why()) {
      return;
    }
    const line = `Exporting ${cf.name} as ${format.label}…`;
    this.running.set({ line, filters: this.filters() });
    this.result.set(undefined);
    this.said.emit(line);
    this.tasks.run(() => this.download(cf, format, this.filters()).finally(() => this.running.set(undefined)));
  }

  private async download(cf: Foundation, { format, accept }: Format, filters: Filters): Promise<void> {
    const body = buildQuery(filters, cf);
    if (!body) {
      return;
    }
    const signal = this.controller.signal;
    const at = new Date();
    let outcome;
    try {
      [outcome] = await settle([cf], async () => {
        const file = await this.host.download(cf.id, body, accept, signal);
        return { file, complete: await exportIsComplete(file, format) };
      }, signal);
    } catch {
      return; // the page went away
    }
    if (!outcome.ok) {
      // It may well have answered for the totals and the list.
      this.finish(false, filters, `No export: ${coverageLine(outcome, 'its export could not be read', true)}`);
      return;
    }
    const { file, complete } = outcome.value;
    const name = exportName(cf.name, at, format, complete);
    this.save(file, name);
    this.finish(complete, filters, complete ? `Saved ${name}` : `Saved ${name}. It is incomplete: the export broke off before its end.`);
  }

  private finish(ok: boolean, filters: Filters, text: string): void {
    const line = this.of(filters, text);
    this.result.set({ ok, line });
    this.said.emit(line);
  }

  /** The line, marked when it is of other filters than those shown. */
  private of(filters: Filters, line: string): string {
    return !this.noDroplets() && sameFilters(filters, this.filters()) ? line : `With the earlier filters: ${line}`;
  }
}
