import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { startDrag } from './pointer-drag';
import { closeOnLeave } from './popup-close';
import type { SignalListViewMode } from './signal-list.component';

export interface SignalListPanelColumn {
  readonly key: string;
  readonly header: string;
  readonly shown: boolean;
  /** The first one: the title of a card, always first in the table. */
  readonly title: boolean;
}

let nextPanelId = 0;

// The Columns button of a list and the panel it opens, a row per column:
// everything a header does by dragging, by buttons too, and hiding. The list
// places the panel: it hangs from the nearest positioned ancestor.
@Component({
  selector: 'app-signal-list-columns-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './signal-list-columns-panel.component.html',
})
export class SignalListColumnsPanelComponent {
  readonly columns = input.required<readonly SignalListPanelColumn[]>();
  readonly view = input.required<SignalListViewMode>();
  // Whether the list has another view, whose columns can be reset as well.
  readonly otherView = input(false);
  readonly showChange = output<{ key: string; shown: boolean }>();
  // To a place among the columns after the title.
  readonly moveColumn = output<{ key: string; to: number }>();
  readonly dropColumn = output<{ key: string; target: string; after: boolean }>();
  readonly resizeColumn = output<{ key: string; by: number }>();
  readonly fitColumn = output<string>();
  readonly resetColumns = output<{ both: boolean }>();

  private readonly injector = inject(Injector);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  protected readonly panelId = `signal-list-columns-${nextPanelId++}`;
  protected readonly open = signal(false);
  // The row whose buttons show without pointing at it.
  protected readonly selected = signal<string | null>(null);
  protected readonly both = signal(false);
  protected readonly isTable = computed(() => this.view() === 'table');
  protected readonly hiddenCount = computed(() => this.columns().filter(c => !c.shown).length);

  constructor() {
    closeOnLeave(this.open, () => this.host, () => this.toggle().nativeElement);
  }

  protected toggleOpen(): void {
    this.both.set(false);
    this.open.update(open => !open);
  }

  // The title is a card's heading, and a table without columns would be empty.
  protected mustShow(col: SignalListPanelColumn): boolean {
    return this.isTable() ? col.shown && this.columns().length - this.hiddenCount() === 1 : col.title;
  }

  protected move(key: string, to: number, by: -1 | 1): void {
    if (to < 0 || to >= this.columns().length - 1) return;
    this.moveColumn.emit({ key, to });
    // Moving a row takes its element out of the page for a moment, and focus
    // with it.
    afterNextRender(() => {
      this.host.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"] [data-test="column-${by < 0 ? 'earlier' : 'later'}"]`)?.focus();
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
      items: () => this.host.querySelectorAll<HTMLElement>('[data-key]'),
      scroller: this.panel()?.nativeElement,
      drop: (target, after) => this.dropColumn.emit({ key: col.key, target, after }),
    });
  }

  protected reset(): void {
    this.resetColumns.emit({ both: this.both() });
    this.both.set(false);
  }
}
