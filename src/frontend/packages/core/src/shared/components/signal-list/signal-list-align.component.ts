import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type { SignalListColumnAlign, SignalListContentAlign, SignalListHeaderAlign, SignalListVerticalAlign } from './signal-list-columns';

interface Choice<V extends string> { readonly value: V; readonly name: string; readonly icon: string }

const HEADER_CHOICES: readonly Choice<SignalListHeaderAlign>[] = [
  { value: 'left', name: 'Left', icon: 'format_align_left' },
  { value: 'center', name: 'Center', icon: 'format_align_center' },
  { value: 'right', name: 'Right', icon: 'format_align_right' },
];
const CONTENT_CHOICES: readonly Choice<SignalListContentAlign>[] = [
  ...HEADER_CHOICES,
  { value: 'numeric', name: 'Numeric', icon: '123' },
];
const VERTICAL_CHOICES: readonly Choice<SignalListVerticalAlign>[] = [
  { value: 'top', name: 'Top', icon: 'vertical_align_top' },
  { value: 'middle', name: 'Middle', icon: 'vertical_align_center' },
  { value: 'bottom', name: 'Bottom', icon: 'vertical_align_bottom' },
];

// The groups of the panel, a line for the content and one for the heading.
const LINES: readonly {
  readonly part: string;
  readonly name: string;
  readonly groups: readonly { readonly field: keyof SignalListColumnAlign; readonly direction: string; readonly choices: readonly Choice<string>[] }[];
}[] = [
  {
    part: 'content', name: 'Content', groups: [
      { field: 'content', direction: 'horizontal', choices: CONTENT_CHOICES },
      { field: 'contentVertical', direction: 'vertical', choices: VERTICAL_CHOICES },
    ],
  },
  {
    part: 'heading', name: 'Heading', groups: [
      { field: 'header', direction: 'horizontal', choices: HEADER_CHOICES },
      { field: 'headerVertical', direction: 'vertical', choices: VERTICAL_CHOICES },
    ],
  },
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
    @for (line of lines; track line.part) {
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span class="w-16">{{ line.name }}</span>
        @for (group of line.groups; track group.field) {
          <div role="radiogroup" [attr.aria-label]="column() + ', ' + line.part + ', ' + group.direction" class="flex gap-1">
            @for (choice of group.choices; track choice.value) {
              <!-- Only the chosen one has a border: high contrast mode would draw a transparent one too. -->
              <label
                [title]="choice.name"
                class="relative grid place-items-center size-7 rounded hover:bg-content-border has-checked:border-2 has-checked:border-primary has-checked:bg-content-bg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary">
                <input type="radio" [attr.data-test]="'align-' + line.part + '-' + choice.value" [name]="id + group.field" [value]="choice.value"
                  [checked]="choice.value === value()[group.field]" (change)="choose(group.field, choice.value)" class="sr-only">
                <span aria-hidden="true" class="material-icons text-xl leading-none">{{ choice.icon }}</span>
                <span class="sr-only">{{ choice.name }}</span>
              </label>
            }
          </div>
        }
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
  protected readonly lines = LINES;

  protected choose(field: keyof SignalListColumnAlign, value: string): void {
    this.valueChange.emit({ [field]: value });
  }
}
