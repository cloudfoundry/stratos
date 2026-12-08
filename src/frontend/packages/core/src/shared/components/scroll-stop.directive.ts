import { DestroyRef, Directive, ElementRef, afterNextRender, inject, input, signal } from '@angular/core';

// A box that scrolls is a Tab stop while it scrolls, so a keyboard user can
// scroll it with the arrow keys (WCAG 2.1.1), and a region named by the
// input, so a screen reader says what the stop is (4.1.2). A box that fits
// gets neither. The lists' scroll box (signal-list) works the same way. The
// focus ring is drawn inside the box, where a parent cannot cut it off.
@Directive({
  selector: '[appScrollStop]',
  standalone: true,
  host: {
    class: 'focus-visible:-outline-offset-2',
    '[attr.tabindex]': 'scrolls() ? 0 : null',
    '[attr.role]': "scrolls() ? 'region' : null",
    '[attr.aria-label]': 'scrolls() ? appScrollStop() : null',
  },
})
export class ScrollStopDirective {
  readonly appScrollStop = input.required<string>();
  readonly scrolls = signal(false);

  constructor() {
    const el: HTMLElement = inject(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    // 1px tolerance: sizes round to whole pixels.
    const update = () => this.scrolls.set(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    afterNextRender(() => {
      update();
      // Resizes change the visible area; content changes change the scroll size.
      const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
      resize?.observe(el);
      const mutation = new MutationObserver(update);
      mutation.observe(el, { childList: true, subtree: true, characterData: true });
      destroyRef.onDestroy(() => {
        resize?.disconnect();
        mutation.disconnect();
      });
    });
  }
}
