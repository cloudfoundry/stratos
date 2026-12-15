import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

export interface PickerGroup {
  /** The heading of the group; empty for options without one. */
  label: string;
  options: { value: string; name: string }[];
}

/**
 * A select and its Add button. The select only holds the choice: in some
 * browsers each arrow key on a closed select changes it, so a change must
 * not act by itself (WCAG 3.2.2). Add gives the choice away, and the
 * select shows its prompt again.
 */
@Component({
  selector: 'app-vulnscan-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex items-end gap-1' },
  template: `
    <label class="flex flex-col gap-1 text-sm text-content-text">
      {{ label() }}
      <select #select [attr.data-test]="'pick-' + name()" [disabled]="disabled()" (change)="choice.set(select.value)"
              class="px-2 py-1 border border-input-border rounded bg-input-bg text-input-text disabled:bg-input-disabled-bg">
        <option value="" [selected]="!choice()">{{ prompt() }}</option>
        @for (group of groups(); track $index) {
          @if (group.label) {
            <optgroup [label]="group.label">
              @for (o of group.options; track o.value) {
                <option [value]="o.value" [selected]="o.value === choice()">{{ o.name }}</option>
              }
            </optgroup>
          } @else {
            @for (o of group.options; track o.value) {
              <option [value]="o.value" [selected]="o.value === choice()">{{ o.name }}</option>
            }
          }
        }
      </select>
    </label>
    <button type="button" class="btn btn-secondary btn-sm" [attr.data-test]="'add-' + name()" [attr.aria-label]="'Add ' + label()"
            [attr.aria-disabled]="!choice() || null" (click)="add()">Add</button>
  `,
})
export class PickerComponent {
  /** Names the controls for tests: pick-<name> and add-<name>. */
  readonly name = input.required<string>();
  readonly label = input.required<string>();
  readonly prompt = input.required<string>();
  readonly groups = input.required<PickerGroup[]>();
  readonly disabled = input(false);
  readonly picked = output<string>();

  private readonly offered = computed(() => this.groups().flatMap(g => g.options.map(o => o.value)));

  /** The value chosen and not added yet; empty for none, or once it is no longer offered. */
  readonly choice = linkedSignal<string[], string>({
    source: this.offered,
    computation: (offered, previous) => (previous && offered.includes(previous.value) ? previous.value : ''),
  });

  add(): void {
    const value = this.choice();
    if (value) {
      this.choice.set('');
      this.picked.emit(value);
    }
  }
}
