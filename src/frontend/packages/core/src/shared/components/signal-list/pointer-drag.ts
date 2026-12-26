/**
 * Follows a pressed pointer until it is released, wherever it goes. Escape,
 * or the browser taking the pointer away, ends it with `kept` false, and so
 * does a move without a button held: the release was missed. Escape is
 * caught on the window, before a dialog or panel can close on it.
 */
export function followPointer(move: (ev: PointerEvent) => void, end: (kept: boolean) => void): void {
  const finish = (kept: boolean) => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKeydown, true);
    end(kept);
  };
  const onMove = (ev: PointerEvent) => (ev.buttons === 0 ? finish(false) : move(ev));
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKeydown = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    finish(false);
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKeydown, true);
}

// The cursor of what is under the pointer would show through a drag.
export const DRAG_CURSOR = ['[&_*]:cursor-grabbing!', '[&_*]:select-none'];
export const RESIZE_CURSOR = ['[&_*]:cursor-col-resize!', '[&_*]:select-none'];

export interface DragOptions {
  /** What is dragged, as the `data-key` of one of the items. */
  readonly key: string;
  /** Shown beside the pointer. */
  readonly text: string;
  /** Where it can go: elements with a `data-key`. */
  readonly items: () => Iterable<HTMLElement>;
  /** Whether the items stand side by side or one under the other. */
  readonly axis: 'x' | 'y';
  /** Scrolls along the axis while the pointer is near its edge. */
  readonly scroller?: HTMLElement | null;
  readonly drop: (target: string, after: boolean) => void;
}

/**
 * Starts dragging one of several items to another place, once the pointer
 * has moved far enough not to be a click. A line shows where it would go;
 * the items stay put until the drop. For the pointer only: whoever offers
 * it also has buttons for the same (WCAG 2.1.1, 2.5.7).
 */
export function startDrag(ev: PointerEvent, { key, text, items, axis, scroller, drop }: DragOptions): void {
  if (ev.button !== 0) return;
  const start = { x: ev.clientX, y: ev.clientY };
  const down = axis === 'y';
  let { x, y } = start;
  let shown: { ghost: HTMLElement; line: HTMLElement; timer: ReturnType<typeof setInterval> } | undefined;
  let at: { key: string; after: boolean } | undefined;

  const place = () => {
    if (!shown) return;
    Object.assign(shown.ghost.style, { left: `${x + 12}px`, top: `${y + 12}px` });
    let best: { distance: number; rect: DOMRect; key: string } | undefined;
    for (const item of items()) {
      const rect = item.getBoundingClientRect();
      const distance = Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));
      if (!best || distance < best.distance) best = { distance, rect, key: item.dataset['key'] ?? '' };
    }
    if (!best) return;
    const { left, right, top, bottom, width, height } = best.rect;
    const after = down ? y > top + height / 2 : x > left + width / 2;
    at = { key: best.key, after };
    Object.assign(shown.line.style, down
      ? { left: `${left}px`, top: `${(after ? bottom : top) - 2}px`, width: `${width}px`, height: '4px' }
      : { left: `${(after ? right : left) - 2}px`, top: `${top}px`, width: '4px', height: `${height}px` });
  };

  const scroll = () => {
    if (!scroller) return;
    const { left, right, top, bottom } = scroller.getBoundingClientRect();
    const by = down ? edge(y, top, bottom, 30) * 8 : edge(x, left, right, 40) * 12;
    if (by === 0) return;
    scroller.scrollBy(down ? { top: by } : { left: by });
    place();
  };

  followPointer(e => {
    x = e.clientX;
    y = e.clientY;
    if (!shown) {
      if (Math.hypot(x - start.x, y - start.y) < 6) return;
      const ghost = overlay('drag-ghost', 'z-50 px-2.5 py-1 rounded bg-primary text-on-primary text-sm font-semibold', text);
      const line = overlay('drag-place', 'z-50 rounded-sm bg-primary');
      shown = { ghost, line, timer: setInterval(scroll, 16) };
      document.body.classList.add(...DRAG_CURSOR);
    }
    place();
  }, kept => {
    if (!shown) return;
    clearInterval(shown.timer);
    shown.ghost.remove();
    shown.line.remove();
    document.body.classList.remove(...DRAG_CURSOR);
    ignoreNextClick();
    if (kept && at && at.key !== key) drop(at.key, at.after);
  });
}

/** -1 or 1 within `margin` of the first or last edge, and past it. */
function edge(at: number, first: number, last: number, margin: number): number {
  return at > last - margin ? 1 : at < first + margin ? -1 : 0;
}

function overlay(test: string, classes: string, text = ''): HTMLElement {
  const el = document.createElement('div');
  el.dataset['test'] = test;
  el.setAttribute('aria-hidden', 'true');
  el.className = `fixed pointer-events-none ${classes}`;
  el.textContent = text;
  document.body.append(el);
  return el;
}

// Releasing the pointer makes a click, which belongs to the drag and not to
// what it was released on. A click from the keyboard has no detail.
function ignoreNextClick(): void {
  const stop = () => {
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointerdown', stop, true);
  };
  const onClick = (ev: MouseEvent) => {
    stop();
    if (ev.detail === 0) return;
    ev.stopPropagation();
    ev.preventDefault();
  };
  window.addEventListener('click', onClick, true);
  window.addEventListener('pointerdown', stop, true);
}
