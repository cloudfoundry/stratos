import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { closeOnLeave } from '@stratosui/core';

export interface PickerList {
  groups: {
    /** The heading of the group; empty for boxes without one. */
    label: string;
    options: { value: string; name: string; checked: boolean }[];
  }[];
  /** What to say in place of boxes, or below those there are so far. */
  note: string;
}

/** A longer list gets a box to find a name in. */
const FIND_FROM = 9;
/** The most boxes drawn: an endpoint can have thousands of apps. */
const MOST = 200;

/**
 * A field that opens a list of checkboxes, All first. Its button says what
 * is chosen. The list is read only while it is open.
 */
@Component({
  selector: 'app-vulnscan-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'relative flex flex-col gap-1 text-sm text-content-text' },
  template: `
    <span [id]="id() + '-label'">{{ label() }}</span>
    <button #toggle type="button" [attr.data-test]="'pick-' + name()" [attr.aria-expanded]="open()" [attr.aria-controls]="open() ? id() + '-list' : null"
            [attr.aria-labelledby]="id() + '-label ' + id() + '-text'" (click)="toggleOpen()"
            class="flex min-h-8 items-center justify-between gap-2 px-2 py-1 border rounded bg-input-bg text-left text-input-text"
            [class]="all() === true ? 'border-input-border' : 'border-primary font-medium'">
      <span [id]="id() + '-text'" class="min-w-0 break-words">{{ text() }}</span>
      <span aria-hidden="true" class="material-icons text-base leading-none">{{ open() ? 'expand_less' : 'expand_more' }}</span>
    </button>
    @if (open()) {
      <div [id]="id() + '-list'" role="group" [attr.aria-labelledby]="id() + '-label'" [attr.data-test]="'list-' + name()"
           class="absolute inset-x-0 top-full z-30 mt-1 flex max-h-[60vh] flex-col gap-1 overflow-auto rounded border border-content-border bg-content-bg p-3 shadow-lg">
        @if (count() > 0) {
          @if (count() >= findFrom) {
            <input #find type="search" [attr.data-test]="'find-' + name()" [attr.aria-label]="'Find ' + many()" [placeholder]="'Find ' + many() + '…'"
                   [value]="wanted()" (input)="wanted.set(find.value)"
                   class="mb-1 px-2 py-1 border border-input-border rounded bg-input-bg text-input-text" />
          }
          <label class="flex min-h-6 items-center gap-2 font-medium">
            <input type="checkbox" [attr.data-test]="name() + '-all'" [checked]="all() === true" [indeterminate]="all() === undefined" (change)="everyToggled.emit()" />
            All {{ many() }}
          </label>
          @for (group of shown().groups; track group.label; let i = $index) {
            <div [attr.role]="group.label ? 'group' : null" [attr.aria-labelledby]="group.label ? id() + '-group-' + i : null" class="flex flex-col gap-1">
              @if (group.label) {
                <p [id]="id() + '-group-' + i" class="mt-1 break-words text-xs text-content-muted">{{ group.label }}</p>
              }
              @for (o of group.options; track o.value) {
                <label class="flex min-h-6 items-center gap-2">
                  <input type="checkbox" [attr.data-test]="name() + '-box'" [value]="o.value" [checked]="o.checked" (change)="toggled.emit(o.value)" />
                  <span class="min-w-0 break-words">{{ o.name }}</span>
                </label>
              }
            </div>
          }
        }
        <p role="status" [attr.data-test]="'note-' + name()" class="text-content-muted empty:hidden">{{ note() }}</p>
      </div>
    }
  `,
})
export class PickerComponent {
  /** Names the controls for tests and in the page. */
  readonly name = input.required<string>();
  readonly label = input.required<string>();
  readonly many = input.required<string>();
  /** What is chosen, in words. */
  readonly text = input.required<string>();
  /** Whether all are chosen, or none; undefined for some. */
  readonly all = input.required<boolean | undefined>();
  readonly list = input.required<() => PickerList>();
  /** The boxes the choice names: they are drawn however long the list is. */
  readonly named = input<string[]>([]);
  readonly toggled = output<string>();
  readonly everyToggled = output<void>();

  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');

  protected readonly findFrom = FIND_FROM;
  protected readonly id = computed(() => `vulnscan-pick-${this.name()}`);
  protected readonly open = signal(false);
  protected readonly wanted = signal('');
  // As they were when the list opened, so that no box goes when it is unchecked.
  private readonly first = signal<ReadonlySet<string>>(new Set());

  protected readonly count = computed(() => this.list()().groups.reduce((n, g) => n + g.options.length, 0));

  protected readonly shown = computed(() => {
    const wanted = this.wanted().trim().toLowerCase();
    const groups = this.list()().groups.map(g => ({ ...g, options: g.options.filter(o => o.name.toLowerCase().includes(wanted)) }));
    const found = groups.flatMap(g => g.options);
    if (found.length > MOST) {
      const first = this.first();
      const drawn = new Set([...found.filter(o => first.has(o.value)), ...found.filter(o => !first.has(o.value))].slice(0, MOST));
      groups.forEach(g => (g.options = g.options.filter(o => drawn.has(o))));
    }
    return { groups: groups.filter(g => g.options.length > 0), found: found.length };
  });

  protected readonly note = computed(() => {
    const { found } = this.shown();
    if (found > MOST) {
      return `${MOST} of ${found} ${this.many()} are shown. Use Find for the others.`;
    }
    return this.list()().note || (found === 0 ? `No ${this.many()} with this in their name` : '');
  });

  constructor() {
    closeOnLeave(this.open, () => this.host, () => this.toggle().nativeElement);
  }

  protected toggleOpen(): void {
    this.wanted.set('');
    this.first.set(new Set(this.named()));
    this.open.update(open => !open);
  }
}
