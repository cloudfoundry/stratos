import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { SEVERITIES, Severity } from '@stratosui/vulnscan-core';

/** The severities that the list and the totals show: a checked box means shown. */
@Component({
  selector: 'app-vulnscan-severity',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <fieldset class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded border border-content-border px-3 pb-2 text-sm text-content-text">
      <legend class="px-1 font-medium">Severity</legend>
      <label class="inline-flex min-h-6 items-center gap-1 border-r border-content-border pr-3">
        <input type="checkbox" data-test="severity-all" [checked]="every()"
               [indeterminate]="!every() && shown().length > 0" (change)="toggleEvery()" />
        All
      </label>
      @for (s of severities; track s) {
        <label class="inline-flex min-h-6 items-center gap-1">
          <input type="checkbox" [attr.data-test]="'severity-' + s"
                 [checked]="shown().includes(s)" (change)="toggle(s)" />
          {{ s }}
        </label>
      }
      <button type="button" data-test="severity-clear" aria-label="Clear severity" [attr.aria-disabled]="shown().length === 0 || null"
              class="min-h-6 px-1 underline aria-disabled:opacity-50 aria-disabled:cursor-not-allowed" (click)="clear()">Clear</button>
    </fieldset>
  `,
})
export class SeverityComponent {
  readonly shown = input.required<Severity[]>();
  readonly shownChange = output<Severity[]>();

  readonly severities = SEVERITIES;
  readonly every = computed(() => this.shown().length === SEVERITIES.length);

  toggleEvery(): void {
    this.shownChange.emit(this.every() ? [] : [...SEVERITIES]);
  }

  toggle(s: Severity): void {
    this.shownChange.emit(SEVERITIES.filter(x => this.shown().includes(x) !== (x === s)));
  }

  clear(): void {
    if (this.shown().length > 0) {
      this.shownChange.emit([]);
    }
  }
}
