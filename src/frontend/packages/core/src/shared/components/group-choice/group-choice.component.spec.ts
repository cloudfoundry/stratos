import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { GroupChoiceComponent } from './group-choice.component';

@Component({
  imports: [GroupChoiceComponent],
  template: `
    <div>
      <app-group-choice nextLabel="Next app: two" topLabel="Back to top of this app" [card]="card()"
        (nextGroup)="next()" (topOfGroup)="top()" />
    </div>`,
})
class HostComponent {
  readonly card = signal(false);
  readonly next = vi.fn();
  readonly top = vi.fn();
}

describe('GroupChoiceComponent', () => {
  async function render(card = false) {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.card.set(card);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement.querySelector('app-group-choice');
    return { host: fixture.componentInstance, el, buttons: [...el.querySelectorAll('button')] };
  }

  it('offers the next group and the top of this one', async () => {
    const { buttons } = await render();
    expect(buttons.map(b => b.textContent?.trim())).toEqual(['Next app: two', 'Back to top of this app']);
  });

  // The row or card under it is a link: a press on the choice must not also
  // follow it.
  it('says which was chosen and keeps the press from the row', async () => {
    const { host, el, buttons } = await render();
    const rowClick = vi.fn();
    el.parentElement!.addEventListener('click', rowClick);
    buttons[0].click();
    buttons[1].click();
    expect(host.next).toHaveBeenCalledTimes(1);
    expect(host.top).toHaveBeenCalledTimes(1);
    expect(rowClick).not.toHaveBeenCalled();
  });

  it('shows only while focus is in it, at a row\'s right or along a card\'s bottom', async () => {
    const row = (await render()).el.classList;
    expect(row).toContain('sr-only');
    expect(row).toContain('focus-within:not-sr-only');
    expect(row).toContain('focus-within:right-2');
    const card = (await render(true)).el.classList;
    expect(card).toContain('focus-within:bottom-2');
    expect(card).toContain('focus-within:flex-wrap');
  });

  it('marks itself as the choice, so focus moves skip it', async () => {
    expect((await render()).el.hasAttribute('data-row-choice')).toBe(true);
  });
});
