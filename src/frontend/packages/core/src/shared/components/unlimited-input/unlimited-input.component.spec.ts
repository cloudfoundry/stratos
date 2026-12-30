import {  Component, ViewChild, provideZonelessChangeDetection, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { ReactiveFormsModule, UntypedFormControl, UntypedFormGroup } from '@angular/forms';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';

import { CoreModule } from '../../../core/core.module';
import { UnlimitedInputComponent } from './unlimited-input.component';

@Component({
  imports: [ReactiveFormsModule, UnlimitedInputComponent],
  template: `
    <form [formGroup]="formGroup">
      <app-unlimited-input name="inputName"
        placeholder="Max amount of memory an app instance can have" suffix="MB">
      </app-unlimited-input>
    </form>`
})
class WrapperComponent {
  @ViewChild(UnlimitedInputComponent, { static: true })
  // strict: assigned by Angular's @ViewChild resolution before the test reads it
  unlimitedInput!: UnlimitedInputComponent;
  formGroup: UntypedFormGroup;

  constructor() {
    this.formGroup = new UntypedFormGroup({
      inputName: new UntypedFormControl(),
    });

  }
}

describe('UnlimitedInputComponent', () => {
  let component: UnlimitedInputComponent;
  let fixture: ComponentFixture<WrapperComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [
        BrowserAnimationsModule,
        CoreModule,
        UnlimitedInputComponent,
        WrapperComponent,
      ],
      schemas: [CUSTOM_ELEMENTS_SCHEMA]
    });
      TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(WrapperComponent);
    component = fixture.componentInstance.unlimitedInput;
    await fixture.whenStable();
    element = fixture.nativeElement;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should show checkbox', () => {
    expect(element.querySelector('[role=checkbox]')).toBeTruthy();
  });

  // WCAG 2.4.6: a quota form holds several of these.
  it('names the checkbox after its limit', () => {
    expect(element.querySelector('[role=checkbox]')!.getAttribute('aria-label'))
      .toBe('Unlimited: Max amount of memory an app instance can have');
  });

  it('should not display suffix', () => {
    expect(element.querySelector('matsuffix')).toBeFalsy();
  });

  it('should display custom suffix', () => {
    expect(element.textContent).toContain('MB');
  });

  it('should disable input if checkbox checked', async () => {
    const input = element.querySelector<HTMLInputElement>('input[type=number]');
    const _checkbox = element.querySelector<HTMLElement>('[role=checkbox]');
    expect(input).toBeTruthy();
    expect(_checkbox).toBeTruthy();

    // Toggle the unlimited flag and call onChange
    component.unlimited = true;
    component.onChange();
    await fixture.whenStable();

    // strict: presence asserted above; the rendered template always has the number input
    expect(input!.disabled).toBeTruthy();
  });

  it('should clear input when checkbox is checked', async () => {
    const input = element.querySelector<HTMLInputElement>('input[type=number]');
    const _checkbox = element.querySelector<HTMLElement>('[role=checkbox]');
    expect(input).toBeTruthy();
    expect(_checkbox).toBeTruthy();
    component.formControl.setValue(2);
    await fixture.whenStable();
    // strict: presence asserted above; the rendered template always has the number input
    expect(input!.value).toEqual('2');

    // Toggle to unlimited (clears the input),
    component.unlimited = true;
    component.onChange();
    await fixture.whenStable();
    expect(input!.value).toEqual('');
  });

  it('should preserve the previous value when checking and unchecking', async () => {
    const input = element.querySelector<HTMLInputElement>('input[type=number]');
    const _checkbox = element.querySelector<HTMLElement>('[role=checkbox]');
    expect(input).toBeTruthy();
    expect(_checkbox).toBeTruthy();
    component.formControl.setValue(2);
    await fixture.whenStable();
    // strict: presence asserted above; the rendered template always has the number input
    expect(input!.value).toEqual('2');

    // Toggle to unlimited (disable input),
    component.unlimited = true;
    component.onChange();
    await fixture.whenStable();
    expect(input!.value).toEqual('');

    // Toggle back from unlimited (enable input and restore value),
    component.unlimited = false;
    component.onChange();
    await fixture.whenStable();
    expect(input!.value).toEqual('2');
  });

  // A form's submit button often waits for an edit; Unlimited is one, also
  // when it follows typing in the same field, which it then disables.
  it.each([false, true])('makes the form dirty and says so (typed first: %s)', typed => {
    const form = component.ctrlContainer.form;
    if (typed) {
      component.formControl.setValue('5');
      component.formControl.markAsDirty();
    }
    let dirtyWhenTold = false;
    const sub = form.statusChanges.subscribe(() => dirtyWhenTold = form.dirty);

    component.onCheckboxChange({ checked: true } as any);

    expect(dirtyWhenTold).toBe(true);
    expect(form.dirty).toBe(true);
    sub.unsubscribe();
  });
});
