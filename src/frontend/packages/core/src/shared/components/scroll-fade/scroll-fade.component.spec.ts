import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { ScrollFadeComponent } from './scroll-fade.component';

// happy-dom has no layout, so the scroll sizes are set by hand.
function sizes(el: HTMLElement, s: Record<string, number>) {
  for (const [k, v] of Object.entries(s)) {
    Object.defineProperty(el, k, { configurable: true, value: v });
  }
}

describe('ScrollFadeComponent', () => {
  it('shows a fade only on the edges that have more to scroll to', async () => {
    await TestBed.configureTestingModule({
      imports: [ScrollFadeComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(ScrollFadeComponent);
    fixture.componentRef.setInput('label', 'Scaling rules');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const body = host.querySelector<HTMLElement>('[data-test="scroll-fade-body"]')!;
    const fades = () => [...host.querySelectorAll('[aria-hidden="true"]')].map(e => e.getAttribute('data-test'));

    expect(fades()).toEqual([]);

    sizes(body, { clientHeight: 100, scrollHeight: 300, scrollTop: 0, clientWidth: 200, scrollWidth: 500, scrollLeft: 0 });
    body.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(fades()).toEqual(['scroll-fade-bottom', 'scroll-fade-right']);

    sizes(body, { scrollTop: 200, scrollLeft: 300 });
    body.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(fades()).toEqual([]);
  });

  it('is a named Tab stop only while the area scrolls', async () => {
    await TestBed.configureTestingModule({
      imports: [ScrollFadeComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    const fixture = TestBed.createComponent(ScrollFadeComponent);
    fixture.componentRef.setInput('label', 'Scaling rules');
    await fixture.whenStable();
    const body = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-test="scroll-fade-body"]')!;
    // New content makes the area measure itself again.
    const fill = async (s: Record<string, number>) => {
      sizes(body, s);
      body.appendChild(document.createElement('span'));
      await new Promise(resolve => setTimeout(resolve));
      await fixture.whenStable();
    };

    await fill({ clientHeight: 100, scrollHeight: 100, clientWidth: 200, scrollWidth: 200 });
    expect(body.hasAttribute('tabindex')).toBe(false);
    expect(body.hasAttribute('role')).toBe(false);

    await fill({ scrollHeight: 300 });
    expect(body.getAttribute('tabindex')).toBe('0');
    expect(body.getAttribute('role')).toBe('region');
    expect(body.getAttribute('aria-label')).toBe('Scaling rules');
  });
});
