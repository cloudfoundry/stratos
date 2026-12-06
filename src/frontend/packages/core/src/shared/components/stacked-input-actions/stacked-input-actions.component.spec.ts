import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { By } from '@angular/platform-browser';

import { BaseTestModulesNoShared, STORE_TEST_PROVIDERS } from "@test-framework/core-test.helper";
import { BooleanIndicatorComponent } from '../boolean-indicator/boolean-indicator.component';
import { StackedInputActionComponent, StackedInputActionResult } from './stacked-input-action/stacked-input-action.component';
import { StackedInputActionsComponent, StackedInputActionsState } from './stacked-input-actions.component';

describe('StackedInputActionsComponent', () => {
  let component: StackedInputActionsComponent;
  let fixture: ComponentFixture<StackedInputActionsComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        ...(STORE_TEST_PROVIDERS || []),
        provideZonelessChangeDetection()
      ],
      imports: [
        ...BaseTestModulesNoShared,
        StackedInputActionsComponent,
        BooleanIndicatorComponent,
        StackedInputActionComponent,
      ],
    });
      TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(StackedInputActionsComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('stateIn', []);
    await fixture.whenStable();
  });

  const host = (): HTMLElement => fixture.nativeElement;
  const addButton = () => host().querySelector<HTMLButtonElement>('button.stacked-input__add')!;
  const resultIcon = () => host().querySelector('app-stacked-input-action app-boolean-indicator .material-icons');
  const pushState = async (result: StackedInputActionResult, message?: string) => {
    fixture.componentRef.setInput('stateIn', [{ key: '0', result, message }] as StackedInputActionsState[]);
    await fixture.whenStable();
  };

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // The Add User dialog switches between usernames and email addresses with
  // its first row already shown; that row must take the new config.
  it('applies a config change to the rows already shown', async () => {
    const config = (isEmailInput: boolean, placeholder: string) =>
      ({ isEmailInput, text: { placeholder, requiredError: 'required', uniqueError: 'not unique' } });
    // The label as a screen reader reads it: the required star is hidden.
    const label = () => {
      const read = host().querySelector('app-stacked-input-action label')?.cloneNode(true) as HTMLElement | undefined;
      read?.querySelectorAll('[aria-hidden="true"]').forEach(n => n.remove());
      return read?.textContent?.trim();
    };
    const row = fixture.debugElement.query(By.directive(StackedInputActionComponent))
      .componentInstance as StackedInputActionComponent;

    fixture.componentRef.setInput('stackedActionConfig', config(false, 'Username'));
    await fixture.whenStable();
    await fixture.whenStable();
    expect(label()).toBe('Username');
    row.textFormControl.setValue('not-an-email');
    expect(row.textFormControl.hasError('email')).toBe(false);

    fixture.componentRef.setInput('stackedActionConfig', config(true, 'Email address'));
    await fixture.whenStable();
    await fixture.whenStable();
    expect(label()).toBe('Email address');
    expect(row.textFormControl.hasError('email')).toBe(true);
  });

  it('disables "Add another" while a row is processing', async () => {
    await fixture.whenStable();
    expect(addButton().disabled).toBe(false);

    await pushState(StackedInputActionResult.PROCESSING);

    expect(addButton().disabled).toBe(true);
  });

  it('shows the succeeded result after processing', async () => {
    await pushState(StackedInputActionResult.PROCESSING);
    expect(resultIcon()).toBeNull();

    await pushState(StackedInputActionResult.SUCCEEDED, 'Invited');

    expect(resultIcon()?.textContent?.trim()).toBe('check_circle');
    expect(host().querySelector('app-stacked-input-action')?.textContent).toContain('Invited');
    expect(addButton().disabled).toBe(false);
  });

  it('shows the failed result after processing', async () => {
    await pushState(StackedInputActionResult.PROCESSING);

    await pushState(StackedInputActionResult.FAILED, 'Could not invite');

    expect(resultIcon()?.textContent?.trim()).toBe('remove_circle');
    expect(host().querySelector('app-stacked-input-action')?.textContent).toContain('Could not invite');
  });

  it('emits each row value under its own key', async () => {
    const emitted: { values: Record<string, string> }[] = [];
    component.stateOut.subscribe(update => emitted.push(update));
    addButton().click();
    await fixture.whenStable();

    const inputs = host().querySelectorAll<HTMLInputElement>('input[data-test="stacked-input"]');
    expect(inputs.length).toBe(2);
    inputs[0].value = 'a@example.com';
    inputs[0].dispatchEvent(new Event('input'));
    inputs[1].value = 'b@example.com';
    inputs[1].dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(emitted.at(-1)?.values).toEqual({ 0: 'a@example.com', 1: 'b@example.com' });
  });

  // Each row is fed by a watcher on its own state. A row that is removed
  // takes its watcher with it; the watchers used to live on until the whole
  // form was destroyed, one more for every row added and removed.
  it('ends a removed row\'s state feed with the row', async () => {
    addButton().click();
    await fixture.whenStable();
    const rows = fixture.debugElement.queryAll(By.directive(StackedInputActionComponent));
    const second = rows[1].componentInstance as StackedInputActionComponent;
    const ended = vi.fn();
    second.stateIn$().subscribe({ complete: ended });
    expect(ended).not.toHaveBeenCalled();

    component.removeComponent(second);
    await fixture.whenStable();

    expect(ended).toHaveBeenCalledTimes(1);
  });
});
