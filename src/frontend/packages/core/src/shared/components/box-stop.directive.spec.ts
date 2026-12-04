import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { BoxStopDirective } from './box-stop.directive';

@Component({
  imports: [BoxStopDirective],
  template: `
    <div appBoxStop role="group" aria-labelledby="t">
      <h3 id="t">Health Check</h3>
      @if (link()) { <a href="/x">More</a> }
    </div>`,
})
class HostComponent {
  readonly link = signal(false);
}

describe('BoxStopDirective', () => {
  async function render(link: boolean) {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.link.set(link);
    await fixture.whenStable();
    return { fixture, box: fixture.nativeElement.querySelector('[appBoxStop]') as HTMLElement };
  }

  const settle = () => new Promise(resolve => setTimeout(resolve));

  it('gives a box with no control a Tab stop', async () => {
    expect((await render(false)).box.getAttribute('tabindex')).toBe('0');
  });

  it('gives a box with a control no extra stop', async () => {
    expect((await render(true)).box.hasAttribute('tabindex')).toBe(false);
  });

  it('follows the box\'s content as it changes', async () => {
    const { fixture, box } = await render(false);
    fixture.componentInstance.link.set(true);
    await fixture.whenStable();
    await settle();
    expect(box.hasAttribute('tabindex')).toBe(false);
    fixture.componentInstance.link.set(false);
    await fixture.whenStable();
    await settle();
    expect(box.getAttribute('tabindex')).toBe('0');
  });
});
