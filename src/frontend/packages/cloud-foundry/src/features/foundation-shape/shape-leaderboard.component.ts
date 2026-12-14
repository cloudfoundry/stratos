import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { RankedRow, takeTop } from './shape-rank';

/**
 * One ranked, named list: name (linked to its console page), value, and a bar
 * proportional to the list's top value. The bar is decoration; the number is
 * always in the text.
 */
@Component({
  selector: 'app-shape-leaderboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, RouterLink],
  template: `
    <div class="flex flex-col gap-1">
      <div class="text-xs font-semibold uppercase tracking-wider text-content-muted">{{ label() }}</div>
      @if (shown().length > 0) {
        <table class="w-full text-sm">
          <caption class="sr-only">{{ label() }}</caption>
          <thead class="sr-only">
            <tr><th scope="col">Name</th><th scope="col">{{ unit() }}</th></tr>
          </thead>
          <tbody>
            @for (row of shown(); track row.guid) {
              <tr>
                <th scope="row" class="py-0.5 pr-3 text-left font-normal align-top">
                  <a [routerLink]="row.link" class="hover:underline">{{ row.name }}</a>
                </th>
                <td class="py-0.5 w-1/2">
                  <div class="flex items-center gap-2">
                    <div class="flex-1 h-2" aria-hidden="true">
                      <div class="h-2 rounded bg-[#2a78d6] dark:bg-[#3987e5]" [style.width.%]="row.pct"></div>
                    </div>
                    <span class="tabular-nums text-content-text min-w-12 text-right">{{ row.value | number }}</span>
                  </div>
                </td>
              </tr>
            }
          </tbody>
        </table>
        @if (shown().length < rows().length) {
          <div class="text-xs text-content-muted">showing {{ shown().length }} of {{ rows().length | number }}</div>
        }
      } @else {
        <div class="text-xs text-content-muted">None</div>
      }
    </div>
  `,
})
export class ShapeLeaderboardComponent {
  label = input.required<string>();
  /** Column name for the value, for assistive technology. */
  unit = input.required<string>();
  rows = input.required<RankedRow[]>();
  /** Rows to show; null shows all. */
  depth = input.required<number | null>();

  readonly shown = computed(() => takeTop(this.rows(), this.depth()));
}
