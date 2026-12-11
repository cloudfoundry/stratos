import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { ErrorForDirective } from './error-for.directive';

@Component({
  template: `
    <div>
      <input id="first"><input id="second">
      @if (required()) { <p class="required" appErrorFor="first">Name is required</p> }
      @if (taken()) { <p class="taken" appErrorFor="first second">Name is taken</p> }
    </div>`,
  imports: [ErrorForDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HostComponent {
  readonly required = signal(false);
  readonly taken = signal(false);
}

describe('ErrorForDirective', () => {
  let fixture: ComponentFixture<HostComponent>;
  let first: HTMLInputElement;

  const errorsOf = (field: HTMLElement) => (field.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
    .map(id => fixture.nativeElement.querySelector(`#${id}`)?.textContent);

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [HostComponent], providers: [provideZonelessChangeDetection()] });
    fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();
    first = fixture.nativeElement.querySelector('#first');
  });

  it('leaves a field without an error alone', () => {
    expect(first.hasAttribute('aria-invalid')).toBe(false);
    expect(first.hasAttribute('aria-describedby')).toBe(false);
  });

  it('marks the field as invalid and describes it with the error', async () => {
    fixture.componentInstance.required.set(true);
    await fixture.whenStable();

    expect(first.getAttribute('aria-invalid')).toBe('true');
    expect(errorsOf(first)).toEqual(['Name is required']);
  });

  it('keeps the field invalid until its last error is gone', async () => {
    const second: HTMLInputElement = fixture.nativeElement.querySelector('#second');
    fixture.componentInstance.required.set(true);
    fixture.componentInstance.taken.set(true);
    await fixture.whenStable();
    expect(errorsOf(first)).toEqual(['Name is required', 'Name is taken']);
    expect(errorsOf(second)).toEqual(['Name is taken']);

    fixture.componentInstance.required.set(false);
    await fixture.whenStable();
    expect(first.getAttribute('aria-invalid')).toBe('true');
    expect(errorsOf(first)).toEqual(['Name is taken']);

    fixture.componentInstance.taken.set(false);
    await fixture.whenStable();
    expect(first.hasAttribute('aria-invalid')).toBe(false);
    expect(first.hasAttribute('aria-describedby')).toBe(false);
  });

  it('keeps the description the field already had', async () => {
    first.setAttribute('aria-describedby', 'hint');
    fixture.componentInstance.required.set(true);
    await fixture.whenStable();
    expect(first.getAttribute('aria-describedby')).toMatch(/^hint /);

    fixture.componentInstance.required.set(false);
    await fixture.whenStable();
    expect(first.getAttribute('aria-describedby')).toBe('hint');
    expect(first.hasAttribute('aria-invalid')).toBe(false);
  });

  it('announces an error that comes while the field is in use, and not one that was there at the start', async () => {
    fixture.componentInstance.required.set(true);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.required').hasAttribute('role')).toBe(false);

    first.classList.add('ng-dirty');
    fixture.componentInstance.taken.set(true);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.taken').getAttribute('role')).toBe('alert');
  });
});
