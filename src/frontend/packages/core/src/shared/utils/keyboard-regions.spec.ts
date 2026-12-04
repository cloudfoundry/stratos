import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { focusGroup, nextRegionEntry, regionEntry } from './keyboard-regions';

describe('keyboard regions', () => {
  let root: HTMLElement;
  const el = (id: string) => root.querySelector<HTMLElement>('#' + id)!;

  beforeEach(() => {
    root = document.createElement('div');
    root.innerHTML = `
      <a id="skip" href="#main">Skip</a>
      <nav data-keyboard-region>
        <a id="home" href="/home">Home</a>
        <a id="apps" href="/apps" aria-current="page">Applications</a>
      </nav>
      <header data-keyboard-region tabindex="-1"><button id="back">Back</button></header>
      <nav data-keyboard-region id="tabs-closed" inert><a href="/x">Closed</a></nav>
      <div data-keyboard-region id="no-controls"><span>Nothing to press</span></div>
      <main>
        <div data-keyboard-region>
          <button id="hidden" style="display: none">Hidden</button>
          <button id="disabled" disabled>Disabled</button>
          <select id="filter"></select>
        </div>
        <a id="row" href="/apps/1">App 1</a>
      </main>
      <div data-keyboard-region><button id="next">Next</button></div>`;
    document.body.appendChild(root);
  });

  afterEach(() => root.remove());

  describe('regionEntry', () => {
    it('lands on the current page link', () => {
      expect(regionEntry(el('apps').parentElement!)).toBe(el('apps'));
    });

    it('lands on the first control that can take focus', () => {
      expect(regionEntry(el('filter').parentElement!)).toBe(el('filter'));
    });

    it('has nothing to land on in a closed or empty region', () => {
      expect(regionEntry(el('tabs-closed'))).toBeNull();
      expect(regionEntry(el('no-controls'))).toBeNull();
    });
  });

  describe('nextRegionEntry', () => {
    const order = ['apps', 'back', 'filter', 'next'];

    it('goes through the regions in page order and wraps round', () => {
      const seen: string[] = [];
      let at: Element | null = el('skip');
      for (let i = 0; i < 5; i++) {
        at = nextRegionEntry(root, at, false);
        seen.push(at!.id);
      }
      expect(seen).toEqual([...order, order[0]]);
    });

    it('goes back with Shift and wraps round', () => {
      const seen: string[] = [];
      let at: Element | null = el('apps');
      for (let i = 0; i < 4; i++) {
        at = nextRegionEntry(root, at, true);
        seen.push(at!.id);
      }
      expect(seen).toEqual(['next', 'filter', 'back', 'apps']);
    });

    it('counts from inside a region, not only from its entry', () => {
      expect(nextRegionEntry(root, el('home'), false)).toBe(el('back'));
    });

    // From a list row in the page content: forward is the next region
    // below, back is the region above.
    it('counts from page content between regions', () => {
      expect(nextRegionEntry(root, el('row'), false)).toBe(el('next'));
      expect(nextRegionEntry(root, el('row'), true)).toBe(el('filter'));
    });

    it('starts at the first region, or the last going back, with no focus', () => {
      expect(nextRegionEntry(root, document.body, false)).toBe(el('apps'));
      expect(nextRegionEntry(root, null, true)).toBe(el('next'));
    });

    it('has nowhere to go on a page without regions', () => {
      expect(nextRegionEntry(document.createElement('div'), null, false)).toBeNull();
    });
  });
});

describe('focusGroup', () => {
  let group: HTMLElement;

  beforeEach(() => {
    group = document.createElement('div');
    group.tabIndex = -1;
    document.body.appendChild(group);
  });

  afterEach(() => {
    group.remove();
  });

  it('focuses the group\'s first control', () => {
    group.innerHTML = '<span>text</span><a href="/x">first</a><button>second</button>';
    focusGroup(group);
    expect(document.activeElement).toBe(group.querySelector('a'));
  });

  it('skips the choice itself', () => {
    group.innerHTML = '<span data-row-choice><button>Next</button></span><p>text only</p>';
    focusGroup(group);
    expect(document.activeElement).toBe(group);
  });

  it('focuses a group with no control itself', () => {
    group.innerHTML = '<p>text only</p>';
    focusGroup(group);
    expect(document.activeElement).toBe(group);
  });

  it('does nothing without a group', () => {
    expect(() => focusGroup(undefined)).not.toThrow();
  });
});
