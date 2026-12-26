import { ChangeDetectionStrategy, Component, ElementRef, computed, input, output, signal, viewChild } from '@angular/core';

import { closeOnLeave } from './popup-close';
import type { SignalListSortKind } from './signal-list-sort';

const KINDS: Record<SignalListSortKind, { readonly name: string; readonly example: string }> = {
  natural: { name: 'Natural', example: 'app-2, app-10' },
  alphanumeric: { name: 'Alphanumeric', example: 'app-10, app-2' },
  semver: { name: 'Semver', example: '1.26.0-rc.3, 1.26.0, 1.26.10' },
};

let nextId = 0;

// How one column sorts: a button with the name of its sort, which opens the
// others with an example of the order each gives.
@Component({
  selector: 'app-signal-list-sort-kind',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      #toggle
      type="button"
      data-test="sort-kind"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="id"
      (click)="open.set(!open())"
      class="inline-flex items-center min-h-6 px-1.5 max-sm:rounded-2xl sm:border-l border-primary hover:bg-content-secondary"><span class="sr-only">{{ column() }} sorts: </span>{{ name() }}<span aria-hidden="true" class="material-icons text-base">arrow_drop_down</span></button>
    @if (open()) {
      <div
        [id]="id"
        data-test="sort-kind-menu"
        role="radiogroup"
        [attr.aria-label]="'How ' + column() + ' sorts'"
        (pointerdown)="$event.stopPropagation()"
        class="absolute left-4 sm:left-0 top-full mt-1 z-30 w-max max-w-[calc(100vw-2rem)] p-1 border border-content-border rounded bg-content-bg shadow-lg">
        @for (kind of choices(); track kind.value) {
          <label class="flex items-baseline gap-2 px-2.5 py-1 rounded hover:bg-content-secondary">
            <input type="radio" data-test="sort-kind-choice" [name]="id" [value]="kind.value" [checked]="kind.value === value()" (change)="valueChange.emit(kind.value)">
            <span>{{ kind.name }}<span class="block text-xs text-content-muted">{{ kind.example }}</span></span>
          </label>
        }
      </div>
    }
  `,
  host: { class: 'sm:relative' },
})
export class SignalListSortKindComponent {
  readonly column = input.required<string>();
  readonly kinds = input.required<readonly SignalListSortKind[]>();
  readonly value = input.required<SignalListSortKind>();
  readonly valueChange = output<SignalListSortKind>();

  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');

  protected readonly id = `signal-list-sort-kind-${nextId++}`;
  protected readonly open = signal(false);
  protected readonly name = computed(() => KINDS[this.value()].name);
  protected readonly choices = computed(() => this.kinds().map(value => ({ value, ...KINDS[value] })));

  constructor() {
    closeOnLeave(this.open, () => this.toggle().nativeElement.parentElement!, () => this.toggle().nativeElement);
  }
}
