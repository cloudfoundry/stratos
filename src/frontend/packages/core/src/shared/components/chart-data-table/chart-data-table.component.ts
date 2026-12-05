import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { ChartConfiguration } from 'chart.js';

let nextId = 0;

export interface ChartDataTableRow {
  label: string;
  values: string[];
}

// The numbers a chart draws, as a table behind a "Show data table" button.
// A canvas chart has no text of its own, so this is its text alternative
// (WCAG 1.1.1). The button is visible: the table helps anyone who cannot
// read exact values off the lines, and a screen reader user is not walked
// through every row unless they ask for it.
@Component({
  selector: 'app-chart-data-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" data-test="chart-data-table-toggle"
      class="mt-2 text-sm text-accent hover:underline"
      [attr.aria-expanded]="open()" [attr.aria-controls]="tableId"
      (click)="open.set(!open())">
      {{ open() ? 'Hide data table' : 'Show data table' }}
    </button>
    @if (open()) {
      <!-- The table scrolls inside a box; a named region and a Tab stop
           so the keyboard can scroll it (WCAG 2.1.1). -->
      <div [id]="tableId" data-test="chart-data-table" tabindex="0" role="region"
        [attr.aria-label]="caption() + ' data'"
        class="mt-2 max-h-64 overflow-auto rounded border border-content-border">
        <table class="w-full text-sm tabular-nums">
          <caption class="sr-only">{{ caption() }}</caption>
          <thead class="sticky top-0 bg-content-secondary">
            <tr>
              <th scope="col" class="px-2 py-1 text-left font-semibold">{{ labelHeader() }}</th>
              @for (name of seriesNames(); track $index) {
                <th scope="col" class="px-2 py-1 text-right font-semibold">{{ name }}</th>
              }
            </tr>
          </thead>
          <tbody>
            @for (row of rows(); track $index) {
              <tr class="border-t border-content-border">
                <th scope="row" class="px-2 py-1 text-left font-normal whitespace-nowrap">{{ row.label }}</th>
                @for (value of row.values; track $index) {
                  <td class="px-2 py-1 text-right">{{ value }}</td>
                }
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class ChartDataTableComponent {
  readonly data = input.required<ChartConfiguration['data']>();
  // Says what the table holds: the chart's title.
  readonly caption = input.required<string>();
  readonly labelHeader = input('Time');
  // Added after each value, e.g. "MB".
  readonly unit = input('');

  protected readonly open = signal(false);
  protected readonly tableId = `chart-data-table-${nextId++}`;

  protected readonly seriesNames = computed(() =>
    this.data().datasets.map((d, i) => d.label || `Series ${i + 1}`));

  readonly rows = computed<ChartDataTableRow[]>(() => {
    const { labels = [], datasets } = this.data();
    const unit = this.unit();
    const format = (v: unknown): string => {
      const n = typeof v === 'number' ? v : (v as { y?: unknown } | null)?.y;
      if (typeof n !== 'number' || Number.isNaN(n)) {
        return '—';
      }
      const text = n.toLocaleString(undefined, { maximumFractionDigits: 2 });
      return unit ? `${text} ${unit}` : text;
    };
    return labels.map((label, i) => ({
      label: label instanceof Date ? label.toLocaleString() : String(label),
      values: datasets.map(d => format(d.data[i])),
    }));
  });
}
