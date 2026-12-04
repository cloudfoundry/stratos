import { DestroyRef, Directive, ElementRef, afterNextRender, inject } from '@angular/core';

import { CONTROL } from '../utils/keyboard-regions';

// A box with no link or button still gets one Tab stop, so a keyboard user
// reaches it and a screen reader reads it (rule 3 of the keyboard access
// plan). The stop goes away while the box holds a control of its own, such
// as a card whose data has links. Give the host a name (a role="group" with
// aria-labelledby), which is what a screen reader says on focus.
@Directive({
  selector: '[appBoxStop]',
  standalone: true,
})
export class BoxStopDirective {
  constructor() {
    const el: HTMLElement = inject(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    const update = () => {
      if (el.querySelector(CONTROL)) {
        el.removeAttribute('tabindex');
      } else if (el.getAttribute('tabindex') !== '0') {
        el.setAttribute('tabindex', '0');
      }
    };
    afterNextRender(() => {
      update();
      const observer = new MutationObserver(update);
      observer.observe(el, { childList: true, subtree: true });
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }
}
