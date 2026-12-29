import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { SignalListColumnAlign, SignalListContentAlign, SignalListHeaderAlign } from './signal-list-columns';

const HEADER_CHOICES: readonly { readonly value: SignalListHeaderAlign; readonly name: string; readonly icon: string }[] = [
  { value: 'left', name: 'Left', icon: 'format_align_left' },
  { value: 'center', name: 'Center', icon: 'format_align_center' },
  { value: 'right', name: 'Right', icon: 'format_align_right' },
];
const CONTENT_CHOICES: readonly { readonly value: SignalListContentAlign; readonly name: string; readonly icon: string }[] = [
  ...HEADER_CHOICES,
  { value: 'numeric', name: 'Numeric', icon: '123' },
];

let nextId = 0;

// How the content and the heading of one column are aligned: a line for
// each, with its choices as icons. They are native radio buttons, so each
// group is one tab stop and the arrow keys choose.
@Component({
  selector: 'app-signal-list-align',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'basis-full order-last grid gap-1 pl-8 pb-1 cursor-default',
    // The row it is in drags.
    '(pointerdown)': '$event.stopPropagation()',
  },
  template: `
    @for (line of lines(); track line.part) {
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span class="w-16">{{ line.name }}</span>
        <div role="radiogroup" [attr.aria-label]="column() + ', ' + line.part + ', horizontal'" class="flex gap-1">
          @for (choice of line.choices; track choice.value) {
            <!-- Only the chosen one has a border: high contrast mode would draw a transparent one too. -->
            <label
              [title]="choice.name"
              class="relative grid place-items-center size-7 rounded hover:bg-content-border has-checked:border-2 has-checked:border-primary has-checked:bg-content-bg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary">
              <input type="radio" [attr.data-test]="'align-' + line.part + '-' + choice.value" [name]="id + line.part" [value]="choice.value"
                [checked]="choice.value === line.value" (change)="valueChange.emit(line.change(choice.value))" class="sr-only">
              <span aria-hidden="true" class="material-icons text-xl leading-none">{{ choice.icon }}</span>
              <span class="sr-only">{{ choice.name }}</span>
            </label>
          }
        </div>
      </div>
    }
  `,
})
export class SignalListAlignComponent {
  readonly column = input.required<string>();
  readonly value = input.required<Required<SignalListColumnAlign>>();
  // Only the part that changes.
  readonly valueChange = output<SignalListColumnAlign>();

  protected readonly id = `signal-list-align-${nextId++}-`;
  protected readonly lines = computed(() => [
    {
      part: 'content', name: 'Content', choices: CONTENT_CHOICES, value: this.value().content,
      change: (value: SignalListContentAlign): SignalListColumnAlign => ({ content: value }),
    },
    {
      part: 'heading', name: 'Heading', choices: HEADER_CHOICES, value: this.value().header,
      change: (value: SignalListContentAlign): SignalListColumnAlign => ({ header: value as SignalListHeaderAlign }),
    },
  ]);
}
