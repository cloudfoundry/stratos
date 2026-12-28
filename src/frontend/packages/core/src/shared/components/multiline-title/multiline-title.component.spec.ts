import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { MultilineTitleComponent } from './multiline-title.component';

describe('MultilineTitleComponent', () => {
  let component: MultilineTitleComponent;
  let fixture: ComponentFixture<MultilineTitleComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [ MultilineTitleComponent ]
    });
    TestBed.compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(MultilineTitleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // A name of more than two lines was cut off, and a card has no other
  // place that shows all of it without a mouse (WCAG 1.4.10).
  it('wraps the whole name', () => {
    const title = (fixture.nativeElement as HTMLElement).querySelector('.app-multiline-title')!;
    expect(title.classList).toContain('wrap-anywhere');
  });
});
