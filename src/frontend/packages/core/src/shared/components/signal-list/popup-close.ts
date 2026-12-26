import { WritableSignal, effect } from '@angular/core';

// What a click gives focus to, or acts on. Safari does not focus a clicked
// button, so document.activeElement alone does not say.
const CONTROL = 'a[href], button, input, select, textarea, label, summary, [tabindex], [contenteditable]';

/**
 * While `open`, Escape, a click outside `root` and focus moving elsewhere
 * close a popup. `root` holds the popup and `toggle`, the button that opens
 * it. The events are caught on their way down from the document: the row
 * menus and stars stop their clicks from reaching it, and a dialog around
 * the list must not close on the same Escape. Call it in an injection
 * context.
 */
export function closeOnLeave(open: WritableSignal<boolean>, root: () => HTMLElement, toggle: () => HTMLElement): void {
  // Whether a control outside the popup has focus. An element around it does
  // not count: a press on the popup's own space, or in Safari on one of its
  // buttons, puts focus on the page's <main>.
  const isFocusElsewhere = () => {
    const focused = document.activeElement;
    return !!focused && !focused.contains(root()) && !root().contains(focused);
  };

  effect(onCleanup => {
    if (!open()) return;

    const onClick = (ev: Event) => {
      const target = ev.target as Element;
      if (root().contains(target)) return;
      open.set(false);
      const control = target.closest(CONTROL);
      if (control && !control.contains(root())) return;
      // No scrolling: the click may be far down a page that scrolls.
      if (!isFocusElsewhere()) toggle().focus({ preventScroll: true });
    };

    const onKeydown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      open.set(false);
      toggle().focus();
    };

    // Open, the popup would cover the control that has focus (WCAG 2.4.11).
    // Removing a focused button of the popup sends no focusin, so a change
    // of what is in it does not close it.
    const onFocusin = () => {
      if (isFocusElsewhere()) open.set(false);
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
}
