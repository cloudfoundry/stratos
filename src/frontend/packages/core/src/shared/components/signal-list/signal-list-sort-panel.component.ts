import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, effect, inject, input, output, signal, viewChild } from '@angular/core';

import { flipLevel } from './signal-list-sort';
import type { SignalListSort, SignalListSortLevel } from './signal-list.component';

export interface SignalListSortColumn {
  readonly key: string;
  readonly header: string;
}

let nextPanelId = 0;

// What a click gives focus to, or acts on. Safari does not focus a clicked
// button, so document.activeElement alone does not say.
const CONTROL = 'a[href], button, input, select, textarea, label, summary, [tabindex], [contenteditable]';

// The Sort button of a multiSort list and the panel it opens: a row per
// level to change, move and remove it, then Add level and Reset. The list
// places the panel: it hangs from the nearest positioned ancestor.
@Component({
  selector: 'app-signal-list-sort-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './signal-list-sort-panel.component.html',
})
export class SignalListSortPanelComponent {
  // The columns a level can sort by.
  readonly columns = input.required<readonly SignalListSortColumn[]>();
  readonly levels = input.required<readonly SignalListSortLevel[]>();
  // What Reset goes back to; without it there is no Reset button.
  readonly defaultSort = input<SignalListSort>();
  readonly levelsChange = output<readonly SignalListSortLevel[]>();
  readonly resetTo = output<SignalListSort>();

  private readonly injector = inject(Injector);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');

  protected readonly panelId = `signal-list-sort-${nextPanelId++}`;
  protected readonly open = signal(false);

  // While the panel is open, Escape, a click outside and focus moving
  // elsewhere close it. The events are caught on their way down from the
  // document: the row menus and stars stop their clicks from reaching it,
  // and a dialog around the list must not close on the same Escape.
  private readonly closeFromOutside = effect(onCleanup => {
    if (!this.open()) return;

    const onClick = (ev: Event) => {
      const target = ev.target as Element;
      if (this.host.contains(target)) return;
      this.open.set(false);
      const control = target.closest(CONTROL);
      if (control && !control.contains(this.host)) return;
      // No scrolling: the click may be far down a page that scrolls.
      if (!this.isFocusElsewhere()) this.toggle().nativeElement.focus({ preventScroll: true });
    };

    const onKeydown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      this.open.set(false);
      this.toggle().nativeElement.focus();
    };

    // Open, the panel would cover the control that has focus (WCAG 2.4.11).
    // Removing a focused button of the panel sends no focusin, so a change
    // of levels does not close it.
    const onFocusin = () => {
      if (this.isFocusElsewhere()) this.open.set(false);
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeydown, true);
    document.addEventListener('focusin', onFocusin, true);
    onCleanup(() => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeydown, true);
      document.removeEventListener('focusin', onFocusin, true);
    });
  });

  // Whether a control outside this component has focus. An element around it
  // does not count: a press on the panel's own space, or in Safari on one of
  // its buttons, puts focus on the page's <main>.
  private isFocusElsewhere(): boolean {
    const focused = document.activeElement;
    return !!focused && !focused.contains(this.host) && !this.host.contains(focused);
  }

  protected header(field: string): string {
    return this.columns().find(c => c.key === field)?.header ?? field;
  }

  // The columns a level can sort by: its own and those no level uses yet.
  // Without a level, the unused ones.
  protected columnsFor(level?: SignalListSortLevel): SignalListSortColumn[] {
    const used = new Set(this.levels().map(l => l.field));
    return this.columns().filter(c => c.key === level?.field || !used.has(c.key));
  }

  protected setField(index: number, field: string): void {
    this.levelsChange.emit(this.levels().map((l, i) => i === index ? { ...l, field } : l));
  }

  protected flip(index: number): void {
    this.levelsChange.emit(this.levels().map((l, i) => i === index ? flipLevel(l) : l));
  }

  protected add(): void {
    const unused = this.columnsFor()[0];
    if (!unused) return;
    this.levelsChange.emit([...this.levels(), { field: unused.key, direction: 'asc' }]);
  }

  protected move(index: number, by: -1 | 1): void {
    const levels = [...this.levels()];
    const to = index + by;
    if (to < 0 || to >= levels.length) return;
    levels.splice(to, 0, ...levels.splice(index, 1));
    this.levelsChange.emit(levels);
    const atEnd = to + by < 0 || to + by >= levels.length;
    this.focusLevel(to, atEnd ? 'select' : `[data-test="sort-level-${by < 0 ? 'up' : 'down'}"]`);
  }

  protected remove(index: number): void {
    const levels = this.levels().filter((_, i) => i !== index);
    if (levels.length === 0) return;
    this.levelsChange.emit(levels);
    this.focusLevel(Math.min(index, levels.length - 1), 'select');
  }

  private focusLevel(index: number, selector: string): void {
    afterNextRender(() => {
      this.host.querySelectorAll('[data-test="sort-level"]')[index]?.querySelector<HTMLElement>(selector)?.focus();
    }, { injector: this.injector });
  }
}
