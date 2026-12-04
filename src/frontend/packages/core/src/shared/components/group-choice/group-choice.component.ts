import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

const BUTTON = 'px-3 py-1.5 rounded-md border border-content-border bg-content-bg text-content-text text-sm shadow-md whitespace-nowrap';

// The choice at the end of a keyboard group, such as a list row or a card:
// on to the next group, or back to the top of this one (rules 4 and 5 of the
// keyboard access plan). It shows while focus is in it, like the skip link:
// at the right of a row, or along the bottom of a card, wrapping to the
// card's width. The page decides the words and where focus goes.
@Component({
  selector: 'app-group-choice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-row-choice': '', '[class]': 'hostClass()' },
  template: `
    <button type="button" [class]="button" (click)="$event.stopPropagation(); nextGroup.emit()">{{ nextLabel() }}</button>
    <button type="button" [class]="button" (click)="$event.stopPropagation(); topOfGroup.emit()">{{ topLabel() }}</button>
  `,
})
export class GroupChoiceComponent {
  readonly nextLabel = input.required<string>();
  readonly topLabel = input.required<string>();
  readonly card = input(false);
  readonly nextGroup = output<void>();
  readonly topOfGroup = output<void>();

  protected readonly button = BUTTON;
  protected readonly hostClass = computed(() => this.card()
    ? 'sr-only focus-within:not-sr-only focus-within:absolute focus-within:inset-x-2 focus-within:bottom-2 focus-within:z-30 focus-within:flex focus-within:flex-wrap focus-within:justify-end focus-within:gap-2'
    : 'sr-only focus-within:not-sr-only focus-within:absolute focus-within:right-2 focus-within:z-30 focus-within:flex focus-within:gap-2');
}
