import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { startDrag } from './pointer-drag';
import { closeOnLeave } from './popup-close';
import { dropIn } from './signal-list-columns';
import { SignalListSortKindComponent } from './signal-list-sort-kind.component';
import { SignalListSortChoice, SignalListSortKind, SignalListSortMode, flipLevel } from './signal-list-sort';
import type { SignalListSortLevel } from './signal-list.component';

export interface SignalListSortColumn {
  readonly key: string;
  readonly header: string;
  /** Not shown in this view, which does not keep the list from sorting by it. */
  readonly hidden: boolean;
  /** The sort in use and those to choose from, when there is a choice. */
  readonly how?: { readonly kinds: readonly SignalListSortKind[]; readonly kind: SignalListSortKind; readonly caseSensitive: boolean };
}

let nextMenuId = 0;

// The sort options of a multiSort list: a chip per level to flip, move and
// remove it, and to say how its column sorts, the choice of a column, what
// the list puts in between (its Match Case), and Reset sort.
@Component({
  selector: 'app-signal-list-sort-options',
  standalone: true,
  imports: [SignalListSortKindComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './signal-list-sort-options.component.html',
  host: { class: 'block' },
})
export class SignalListSortOptionsComponent {
  // The columns a level can sort by.
  readonly columns = input.required<readonly SignalListSortColumn[]>();
  readonly levels = input.required<readonly SignalListSortLevel[]>();
  readonly mode = input.required<SignalListSortMode>();
  // Without a default sort to go back to there is no Reset button.
  readonly canReset = input(false);
  readonly levelsChange = output<readonly SignalListSortLevel[]>();
  readonly choiceChange = output<{ key: string; choice: SignalListSortChoice }>();
  readonly resetSort = output<void>();

  private readonly injector = inject(Injector);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly pickRoot = viewChild.required<ElementRef<HTMLElement>>('pickRoot');
  private readonly pick = viewChild.required<ElementRef<HTMLElement>>('pick');

  protected readonly menuId = `signal-list-sort-pick-${nextMenuId++}`;
  protected readonly picking = signal(false);
  protected readonly several = computed(() => this.levels().length > 1);
  protected readonly unused = computed(() => this.columns().filter(c => !this.levels().some(l => l.field === c.key)));

  constructor() {
    closeOnLeave(this.picking, () => this.pickRoot().nativeElement, () => this.pick().nativeElement);
  }

  protected header(field: string): string {
    return this.column(field)?.header ?? field;
  }

  protected column(field: string): SignalListSortColumn | undefined {
    return this.columns().find(c => c.key === field);
  }

  protected flip(index: number): void {
    this.levelsChange.emit(this.levels().map((l, i) => i === index ? flipLevel(l) : l));
  }

  protected move(index: number, by: -1 | 1): void {
    const levels = [...this.levels()];
    const to = index + by;
    if (to < 0 || to >= levels.length) return;
    levels.splice(to, 0, ...levels.splice(index, 1));
    this.levelsChange.emit(levels);
    this.focusChip(to, by < 0 ? 'sort-chip-earlier' : 'sort-chip-later');
  }

  protected remove(index: number): void {
    const levels = this.levels().filter((_, i) => i !== index);
    this.levelsChange.emit(levels);
    this.focusChip(Math.min(index, levels.length - 1), 'sort-chip-flip');
  }

  // Touch scrolls; the buttons do the same.
  protected drag(ev: PointerEvent, level: SignalListSortLevel): void {
    if (!this.several() || ev.pointerType === 'touch') return;
    startDrag(ev, {
      key: level.field,
      text: this.header(level.field),
      axis: 'x',
      items: () => this.host.querySelectorAll<HTMLElement>('[data-test="sort-chip"]'),
      drop: (target, after) => {
        const levels = this.levels();
        const order = dropIn(levels.map(l => l.field), level.field, target, after);
        this.levelsChange.emit([...levels].sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field)));
      },
    });
  }

  protected choose(field: string): void {
    const level: SignalListSortLevel = { field, direction: 'asc' };
    this.picking.set(false);
    this.levelsChange.emit(this.mode() === 'multi' ? [...this.levels(), level] : [level]);
    this.pick().nativeElement.focus();
  }

  // Moving a chip takes its element out of the page for a moment, and focus
  // with it.
  private focusChip(index: number, test: string): void {
    afterNextRender(() => {
      this.host.querySelectorAll('[data-test="sort-chip"]')[index]?.querySelector<HTMLElement>(`[data-test="${test}"]`)?.focus();
    }, { injector: this.injector });
  }
}
