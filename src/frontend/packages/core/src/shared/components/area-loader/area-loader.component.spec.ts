import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { AppAreaLoaderComponent } from './area-loader.component';

describe('AppAreaLoaderComponent', () => {
  it('sweeps the shimmer message between two readable text colours', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const fixture = TestBed.createComponent(AppAreaLoaderComponent);
    fixture.componentRef.setInput('variant', 'shimmer');
    await fixture.whenStable();

    const text = (fixture.nativeElement as HTMLElement).querySelector('.busy-shimmer')!;
    expect(text.classList).toContain('from-content-muted');
    expect(text.classList).toContain('via-primary');
    expect(text.classList).toContain('to-content-muted');
    // A colour mixed with transparent fades the letters below 4.5:1.
    expect(text.getAttribute('style') ?? '').not.toContain('transparent');
  });
});
