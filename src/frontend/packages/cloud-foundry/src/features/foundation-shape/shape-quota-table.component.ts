import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { OrgMemoryRow } from './shape-quotas';
import { takeTop } from './shape-rank';

/**
 * Orgs by memory utilisation, named: org (linked to its page), quota, memory
 * used, limit and percent. Follows the leaderboards' shape and depth control;
 * the bar is decoration, the numbers are always in the text.
 */
@Component({
  selector: 'app-shape-quota-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, RouterLink],
  template: `
    <div class="flex flex-col gap-1">
      <div class="text-xs font-semibold uppercase tracking-wider text-content-muted">Orgs by memory utilisation</div>
      @if (shown().length > 0) {
        <table class="w-full text-sm">
          <caption class="sr-only">Orgs by memory utilisation</caption>
          <thead class="text-xs text-content-muted">
            <tr>
              <th scope="col" class="text-left font-normal">Org</th>
              <th scope="col" class="text-left font-normal">Quota</th>
              <th scope="col" class="text-right font-normal">Used MB</th>
              <th scope="col" class="text-right font-normal">Limit MB</th>
              <th scope="col" class="text-right font-normal">Used</th>
            </tr>
          </thead>
          <tbody>
            @for (row of shown(); track row.guid) {
              <tr>
                <th scope="row" class="py-0.5 pr-3 text-left font-normal align-top">
                  <a [routerLink]="row.link" class="hover:underline">{{ row.name }}</a>
                </th>
                <td class="py-0.5 pr-3 text-content-muted">{{ row.quotaName }}</td>
                <td class="py-0.5 text-right tabular-nums">{{ row.usedMb | number }}</td>
                <td class="py-0.5 text-right tabular-nums">{{ row.limitMb | number }}</td>
                <td class="py-0.5 pl-3 text-right tabular-nums">{{ row.pct }}%</td>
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
export class ShapeQuotaTableComponent {
  /** Already ranked and limited to orgs with a memory limit. */
  rows = input.required<OrgMemoryRow[]>();
  /** Rows to show; null shows all. */
  depth = input.required<number | null>();

  readonly shown = computed(() => takeTop(this.rows(), this.depth()));
}
