import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { startDrag } from './pointer-drag';
import { closeOnLeave } from './popup-close';
import { SignalListAlignComponent } from './signal-list-align.component';
import type { SignalListColumnAlign } from './signal-list-columns';
import type { SignalListViewMode } from './signal-list.component';

export interface SignalListPanelColumn {
  readonly key: string;
  readonly header: string;
  readonly shown: boolean;
  /** The first one: the title of a card, and the first of its group in the table. */
  readonly title: boolean;
  /** Stays in view while the table scrolls sideways. */
  readonly fixed: boolean;
  /** There is no room to fix it as well. */
  readonly full: boolean;
  /** Its text goes on below when it does not fit. */
  readonly wrap: boolean;
  readonly align: Required<SignalListColumnAlign>;
}

let nextPanelId = 0;

// The Columns button of a list and the panel it opens, a row per column:
// everything a header does by dragging, by buttons too, hiding, and which
// ones stay in view while the table scrolls sideways. The list places the
// panel: it hangs from the nearest positioned ancestor.
@Component({
  selector: 'app-signal-list-columns-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SignalListAlignComponent],
  templateUrl: './signal-list-columns-panel.component.html',
})
export class SignalListColumnsPanelComponent {
  readonly columns = input.required<readonly SignalListPanelColumn[]>();
  readonly view = input.required<SignalListViewMode>();
  // Whether the list has another view, whose columns can be reset as well.
  readonly otherView = input(false);
  // The columns head cards of statistics: no width, and nothing to fix.
  readonly statistics = input(false);
  readonly showChange = output<{ key: string; shown: boolean }>();
  // Whether the window is too narrow for any column to stay in view.
  readonly narrow = input(false);
  // By one place in its group.
  readonly moveColumn = output<{ key: string; by: -1 | 1 }>();
  readonly fixColumn = output<{ key: string; fixed: boolean }>();
  readonly dropColumn = output<{ key: string; target: string; after: boolean }>();
  readonly resizeColumn = output<{ key: string; by: number }>();
  readonly fitColumn = output<string>();
  readonly wrapColumn = output<{ key: string; wrap: boolean }>();
  readonly alignColumn = output<{ key: string; align: SignalListColumnAlign }>();
  readonly resetColumns = output<{ both: boolean }>();

  private readonly injector = inject(Injector);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  protected readonly panelId = `signal-list-columns-${nextPanelId++}`;
  protected readonly open = signal(false);
  // The row whose buttons show without pointing at it.
  protected readonly selected = signal<string | null>(null);
  // The column whose alignment is open below its row.
  protected readonly aligning = signal<string | null>(null);
  protected readonly both = signal(false);
  protected readonly isTable = computed(() => this.view() === 'table');
  protected readonly hasTable = computed(() => this.isTable() && !this.statistics());
  protected readonly groups = computed<{ name: string; test: string; columns: readonly SignalListPanelColumn[] }[]>(() => {
    const columns = this.columns();
    // Statistics keeps the groups of the table without their names: its
    // cards are in the table's order, and a column moves within its group.
    return this.isTable()
      ? [
        { name: 'Stay in view', test: 'columns-fixed', columns: columns.filter(c => c.fixed) },
        { name: 'Scroll sideways', test: 'columns-scrolling', columns: columns.filter(c => !c.fixed) },
      ].map(group => (this.statistics() ? { ...group, name: '' } : group))
      : [{ name: '', test: 'columns-all', columns }];
  });
  protected readonly fixNote = computed(() => {
    if (!this.hasTable()) return '';
    if (this.narrow()) return 'In a narrow window every column scrolls.';
    return this.columns().some(c => c.full) ? 'Frozen columns can take up half the list. Freeze is off for a column that would take more.' : '';
  });
  protected readonly hiddenCount = computed(() => this.columns().filter(c => !c.shown).length);

  constructor() {
    closeOnLeave(this.open, () => this.host, () => this.toggle().nativeElement);
  }

  protected toggleOpen(): void {
    this.both.set(false);
    this.aligning.set(null);
    this.open.update(open => !open);
  }

  // The title is a card's heading, and a table without columns would be empty.
  protected mustShow(col: SignalListPanelColumn): boolean {
    return this.isTable() ? col.shown && this.columns().length - this.hiddenCount() === 1 : col.title;
  }

  protected move(key: string, by: -1 | 1, atEnd: boolean): void {
    if (atEnd) return;
    this.moveColumn.emit({ key, by });
    this.focusIn(key, by < 0 ? 'column-earlier' : 'column-later');
  }

  protected fix(col: SignalListPanelColumn): void {
    if (this.fixOff(col)) return;
    this.fixColumn.emit({ key: col.key, fixed: !col.fixed });
    this.focusIn(col.key, 'column-fix');
  }

  protected fixOff(col: SignalListPanelColumn): boolean {
    return !col.fixed && (this.narrow() || col.full);
  }

  // Moving a row takes its element out of the page for a moment, and focus
  // with it.
  private focusIn(key: string, test: string): void {
    afterNextRender(() => {
      this.host.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"] [data-test="${test}"]`)?.focus();
    }, { injector: this.injector });
  }

  // With a mouse the whole row drags; touch needs the dots, so that a swipe
  // still scrolls the panel.
  protected press(ev: PointerEvent, col: SignalListPanelColumn): void {
    this.selected.set(col.key);
    const target = ev.target as Element;
    if (col.title || target.closest('button, input') || (ev.pointerType === 'touch' && !target.closest('[data-test="column-handle"]'))) return;
    startDrag(ev, {
      key: col.key,
      text: col.header,
      axis: 'y',
      items: () => target.closest('ul')!.querySelectorAll<HTMLElement>('[data-key]'),
      scroller: this.panel()?.nativeElement,
      drop: (target, after) => this.dropColumn.emit({ key: col.key, target, after }),
    });
  }

  protected reset(): void {
    this.resetColumns.emit({ both: this.both() });
    this.both.set(false);
  }
}
