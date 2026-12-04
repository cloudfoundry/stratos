// F6 and Shift+F6 move focus between the regions of the page: the side
// menu, page header, page tabs, action bar, list filters, a form's step
// buttons, the open side panel and an open modeless dialog, each marked
// with REGION. WCAG does not ask for this; it saves a keyboard user the Tab
// presses through each of those blocks.
export const REGION = 'data-keyboard-region';

export const CONTROL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const usable = (el: Element) => !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true });

// Where focus lands in a region: the current page's link, otherwise the
// first control that can take focus. Null when there is none.
export function regionEntry(region: Element): HTMLElement | null {
  const current = region.querySelector<HTMLElement>('[aria-current="page"]');
  if (current && usable(current)) {
    return current;
  }
  return [...region.querySelectorAll<HTMLElement>(CONTROL)].find(usable) ?? null;
}

// Where F6 (or Shift+F6, `back`) goes from the focused element: the entry of
// the next (or previous) region in page order, wrapping round. Focus outside
// every region, in the page content, counts from where it is.
export function nextRegionEntry(root: ParentNode, from: Element | null, back: boolean): HTMLElement | null {
  const regions = [...root.querySelectorAll(`[${REGION}]`)]
    .map(region => ({ region, entry: regionEntry(region) }))
    .filter((r): r is { region: Element, entry: HTMLElement } => !!r.entry);
  if (!regions.length) {
    return null;
  }
  // The last region that holds `from` or comes before it.
  let at = -1;
  if (from && from !== from.ownerDocument.body) {
    regions.forEach(({ region }, i) => {
      if (region.contains(from) || region.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING) {
        at = i;
      }
    });
  }
  const inside = at >= 0 && regions[at].region.contains(from);
  const to = back ? (inside ? at - 1 : at) : at + 1;
  return regions[(to + regions.length) % regions.length].entry;
}

// Where an end-of-group choice sends focus (a list row, a card): the
// group's first control outside the choice, or the group itself when it
// has none (tabindex -1), so a screen reader reads it.
export function focusGroup(group: HTMLElement | undefined): void {
  if (!group) {
    return;
  }
  const first = [...group.querySelectorAll<HTMLElement>(CONTROL)].find(el => !el.closest('[data-row-choice]'));
  (first ?? group).focus();
}
