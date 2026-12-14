import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { ExportTimingRow } from './shape-timings';

/**
 * Raw CAPI against the console's native handler, one pair of bars per
 * resource on a shared scale. The bars are decoration (aria-hidden): every
 * figure is also in the text beside them, which says which method produced it.
 */
@Component({
  selector: 'app-shape-timing-bars',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe],
  template: `
    <div class="flex flex-col gap-3">
      @for (row of rows(); track row.key) {
        <div class="flex flex-col gap-1" [attr.data-test]="'timing-row-' + row.key">
          <div class="text-xs font-semibold uppercase tracking-wider text-content-muted">
            {{ row.label }}
            <span class="font-normal normal-case tracking-normal">
              &mdash; {{ row.scope === 'full_drain' ? 'every page' : 'first page' }}, {{ row.method }}
            </span>
          </div>
          <div class="flex flex-col gap-[2px]" aria-hidden="true">
            <div class="h-2 rounded bg-[#2a78d6] dark:bg-[#3987e5]" [style.width.%]="row.rawPct"></div>
            <div class="h-2 rounded bg-[#d97706] dark:bg-[#f59e0b]" [style.width.%]="row.nativePct"></div>
          </div>
          <div class="text-xs text-content-muted tabular-nums">
            raw {{ row.raw_ms | number: '1.0-0' }} ms
            @if (row.raw_server_ms !== undefined) { (server {{ row.raw_server_ms | number: '1.0-0' }} ms) }
            &nbsp;&middot;&nbsp; native {{ row.native_ms | number: '1.0-0' }} ms
            @if (row.native_server_ms !== undefined) { (server {{ row.native_server_ms | number: '1.0-0' }} ms) }
          </div>
        </div>
      }
    </div>
  `,
})
export class ShapeTimingBarsComponent {
  /** Resource key → exported row. */
  resources = input.required<Record<string, ExportTimingRow>>();

  readonly rows = computed(() => {
    const entries = Object.entries(this.resources());
    const longest = Math.max(1, ...entries.flatMap(([, r]) => [r.raw_ms, r.native_ms]));
    return entries.map(([key, r]) => ({
      key,
      label: key.replace(/_/g, ' '),
      ...r,
      rawPct: Math.max(1, (r.raw_ms / longest) * 100),
      nativePct: Math.max(1, (r.native_ms / longest) * 100),
    }));
  });
}
