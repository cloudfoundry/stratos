import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { JsonViewerComponent } from './json-viewer.component';

describe('JsonViewerComponent', () => {
  let component: JsonViewerComponent;
  let fixture: ComponentFixture<JsonViewerComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [ JsonViewerComponent ]
    });
    TestBed.compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(JsonViewerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('says whether a branch of the tree is open', async () => {
    fixture.componentRef.setInput('json', { image: { tag: 'v1' } });
    await fixture.whenStable();
    const branch = fixture.nativeElement.querySelector('[role=button]') as HTMLElement;
    // A section cannot take the button role.
    expect(branch.tagName).toBe('DIV');
    expect(branch.getAttribute('aria-expanded')).toBe('true');
    branch.click();
    await fixture.whenStable();
    expect(branch.getAttribute('aria-expanded')).toBe('false');
  });
});
