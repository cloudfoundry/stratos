import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { ScrollStopDirective } from './scroll-stop.directive';

@Component({
  imports: [ScrollStopDirective],
  template: `<div appScrollStop="Steps">@for (s of steps(); track s) { <span>{{ s }}</span> }</div>`,
})
class HostComponent {
  readonly steps = signal(['One']);
}

describe('ScrollStopDirective', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve));

  async function render() {
    const fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();
    const box = fixture.nativeElement.querySelector('[appScrollStop]') as HTMLElement;
    Object.defineProperty(box, 'clientWidth', { configurable: true, value: 100 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 40 });
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 40 });
    return { fixture, box };
  }

  // The content changes, so the box measures itself again.
  async function grow(fixture: { componentInstance: HostComponent; whenStable(): Promise<unknown> }, box: HTMLElement, scrollWidth: number) {
    Object.defineProperty(box, 'scrollWidth', { configurable: true, value: scrollWidth });
    fixture.componentInstance.steps.update(s => [...s, 'Step ' + s.length]);
    await settle();
    await fixture.whenStable();
  }

  it('is a named Tab stop only while the box scrolls', async () => {
    const { fixture, box } = await render();
    await grow(fixture, box, 100);
    expect(box.hasAttribute('tabindex')).toBe(false);
    expect(box.hasAttribute('role')).toBe(false);
    expect(box.hasAttribute('aria-label')).toBe(false);

    await grow(fixture, box, 300);
    expect(box.getAttribute('tabindex')).toBe('0');
    expect(box.getAttribute('role')).toBe('region');
    expect(box.getAttribute('aria-label')).toBe('Steps');

    await grow(fixture, box, 100);
    expect(box.hasAttribute('tabindex')).toBe(false);
    expect(box.hasAttribute('role')).toBe(false);
  });
});
