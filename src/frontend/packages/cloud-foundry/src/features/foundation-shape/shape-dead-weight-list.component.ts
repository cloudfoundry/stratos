import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { DeadRow } from './shape-dead-weight';
import { takeTop } from './shape-rank';

/**
 * One dead-weight list: a count heading, then name, why and a link, capped at
 * the page's depth. null rows mean the drain has not run, which is not "None".
 */
@Component({
  selector: 'app-shape-dead-weight-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <div class="flex flex-col gap-1">
      <div class="text-xs font-semibold uppercase tracking-wider text-content-muted">
        {{ label() }}@if (rows(); as all) { ({{ all.length }}) }
      </div>
      @if (rows(); as all) {
        @if (shown().length > 0) {
          <table class="w-full text-sm">
            <caption class="sr-only">{{ label() }}</caption>
            <thead class="sr-only">
              <tr><th scope="col">Name</th><th scope="col">Why</th></tr>
            </thead>
            <tbody>
              @for (row of shown(); track row.guid) {
                <tr>
                  <th scope="row" class="py-0.5 pr-3 text-left font-normal align-top">
                    <a [routerLink]="row.link" class="hover:underline">{{ row.name }}</a>
                  </th>
                  <td class="py-0.5 text-content-muted">{{ row.why }}</td>
                </tr>
              }
            </tbody>
          </table>
          @if (note()) {
            <div class="text-xs text-content-muted">{{ note() }}</div>
          }
          @if (shown().length < all.length) {
            <div class="text-xs text-content-muted">showing {{ shown().length }} of {{ all.length }}</div>
          }
        } @else {
          <div class="text-xs text-content-muted">None</div>
          @if (note()) {
            <div class="text-xs text-content-muted">{{ note() }}</div>
          }
        }
      } @else {
        <div class="text-xs text-content-muted">{{ unavailable() }}</div>
      }
    </div>
  `,
})
export class ShapeDeadWeightListComponent {
  label = input.required<string>();
  /** null = the data this list needs has not been loaded. */
  rows = input.required<DeadRow[] | null>();
  /** Rows to show; null shows all. */
  depth = input.required<number | null>();
  /** What to say in place of the list when its data is not loaded. */
  unavailable = input('not loaded yet');
  /** A caveat on the rows shown, e.g. that the data behind them is incomplete. */
  note = input<string | null>(null);

  readonly shown = computed(() => takeTop(this.rows() ?? [], this.depth()));
}
