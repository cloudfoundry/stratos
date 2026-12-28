import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { AppErrorComponent, AppInputDirective, CustomFormFieldComponent } from './custom-form-field.component';
import { CustomOptionComponent, CustomSelectComponent } from '../custom-select/custom-select.component';

describe('CustomFormFieldComponent — Tailwind state-class getters (FWT-956)', () => {
  let component: CustomFormFieldComponent;
  let fixture: ComponentFixture<CustomFormFieldComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [CustomFormFieldComponent],
    });
    fixture = TestBed.createComponent(CustomFormFieldComponent);
    component = fixture.componentInstance;
  });

  describe('prefixSuffixColorClasses', () => {
    it('returns muted text when no state flags are set', () => {
      expect(component.prefixSuffixColorClasses).toContain('text-content-muted');
    });

    it('returns focus-border text when focused (no validity yet)', () => {
      component.focused = true;
      expect(component.prefixSuffixColorClasses).toContain('text-input-focus-border');
    });

    it('invalid takes precedence over focused', () => {
      component.focused = true;
      // isInvalid getter requires ngControl; we mimic by stubbing the getter behavior
      // through the underlying flag. Direct-property simulation of NgControl is heavier
      // than this test needs — test the getter via spying on isInvalid.
      Object.defineProperty(component, 'isInvalid', { get: () => true, configurable: true });
      expect(component.prefixSuffixColorClasses).toContain('text-danger');
    });

    it('valid takes precedence over focused (and falls back when not invalid)', () => {
      component.focused = true;
      Object.defineProperty(component, 'isInvalid', { get: () => false, configurable: true });
      Object.defineProperty(component, 'isValid', { get: () => true, configurable: true });
      expect(component.prefixSuffixColorClasses).toContain('text-success');
    });
  });

  describe('underlineColorClasses', () => {
    it('returns input-border bg when no state flags are set', () => {
      expect(component.underlineColorClasses).toContain('bg-input-border');
    });

    it('returns transparent when focused (and not yet validated)', () => {
      component.focused = true;
      expect(component.underlineColorClasses).toContain('bg-transparent');
    });

    it('invalid colors the underline danger regardless of focus', () => {
      component.focused = true;
      Object.defineProperty(component, 'isInvalid', { get: () => true, configurable: true });
      expect(component.underlineColorClasses).toContain('bg-danger');
    });

    it('valid colors the underline success', () => {
      Object.defineProperty(component, 'isInvalid', { get: () => false, configurable: true });
      Object.defineProperty(component, 'isValid', { get: () => true, configurable: true });
      expect(component.underlineColorClasses).toContain('bg-success');
    });
  });

  describe('rippleColorClasses', () => {
    it('default: focus-border bg, scale-x-0 (collapsed)', () => {
      const cls = component.rippleColorClasses;
      expect(cls).toContain('bg-input-focus-border');
      expect(cls).toContain('scale-x-0');
    });

    it('focused: scale-x-100 (expanded)', () => {
      component.focused = true;
      expect(component.rippleColorClasses).toContain('scale-x-100');
    });

    it('color=accent uses accent bg', () => {
      fixture.componentRef.setInput('color', 'accent');
      expect(component.rippleColorClasses).toContain('bg-accent');
    });

    it('color=warn forces danger bg', () => {
      fixture.componentRef.setInput('color', 'warn');
      expect(component.rippleColorClasses).toContain('bg-danger');
    });

    it('invalid forces danger bg even when color=accent', () => {
      fixture.componentRef.setInput('color', 'accent');
      Object.defineProperty(component, 'isInvalid', { get: () => true, configurable: true });
      expect(component.rippleColorClasses).toContain('bg-danger');
    });

    it('valid uses success bg', () => {
      Object.defineProperty(component, 'isInvalid', { get: () => false, configurable: true });
      Object.defineProperty(component, 'isValid', { get: () => true, configurable: true });
      expect(component.rippleColorClasses).toContain('bg-success');
    });
  });
});

@Component({
  template: `
    <app-form-field>
      <input appInput [formControl]="name" placeholder="Name" required>
      @if (name.hasError('taken')) {
        <app-error>That name is taken</app-error>
      }
    </app-form-field>
  `,
  imports: [ReactiveFormsModule, CustomFormFieldComponent, AppInputDirective, AppErrorComponent],
})
class ProjectedErrorHostComponent {
  name = new FormControl('', [
    Validators.required,
    (c: AbstractControl): ValidationErrors | null => (c.value === 'taken' ? { taken: true } : null),
  ]);
}

describe('CustomFormFieldComponent — projected <app-error>', () => {
  async function setup() {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [ProjectedErrorHostComponent],
    });
    const fixture = TestBed.createComponent(ProjectedErrorHostComponent);
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const input = host.querySelector<HTMLInputElement>('input')!;
    return { fixture, host, input };
  }

  function type(input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** The field's error line, read through the input's aria-errormessage. */
  function errorFor(host: HTMLElement, input: HTMLInputElement): string | undefined {
    const id = input.getAttribute('aria-errormessage');
    return id ? host.querySelector(`#${id}`)?.textContent?.trim() : undefined;
  }

  it('shows the projected text instead of the stock line', async () => {
    const { fixture, host, input } = await setup();
    type(input, 'taken');
    await fixture.whenStable();

    const line = host.querySelector('.form-field-error');
    expect(line?.textContent?.trim()).toBe('That name is taken');
    expect(host.textContent).not.toContain('Invalid value');
  });

  it('shows the stock line when no projected error is rendered', async () => {
    const { fixture, host, input } = await setup();
    type(input, 'x');
    type(input, '');
    await fixture.whenStable();

    expect(host.querySelector('app-error')).toBeNull();
    expect(host.querySelector('.form-field-error')?.textContent?.trim()).toBe('This field is required');
  });

  it('shows no error while the field shows no errors', async () => {
    const { fixture, host } = await setup();
    fixture.componentInstance.name.setValue('taken');
    await fixture.whenStable();

    expect(host.querySelector('.form-field-error')).toBeNull();
    expect(host.textContent).not.toContain('That name is taken');
  });

  it('makes the projected text the accessible error message', async () => {
    const { fixture, host, input } = await setup();
    type(input, 'taken');
    await fixture.whenStable();

    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(errorFor(host, input)).toBe('That name is taken');
  });

  it('goes back to the stock line when the projected error clears', async () => {
    const { fixture, host, input } = await setup();
    type(input, 'taken');
    await fixture.whenStable();
    type(input, '');
    await fixture.whenStable();

    expect(errorFor(host, input)).toBe('This field is required');
  });
});

// The floating label is the input's placeholder. A form that binds it can
// set it after the field has read it (the Connect dialog's credentials take
// their names from the endpoint type), so the label follows later changes.
@Component({
  standalone: true,
  imports: [CustomFormFieldComponent, AppInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-form-field><input appInput [placeholder]="label()"></app-form-field>`,
})
class BoundPlaceholderHostComponent {
  label = signal('');
}

describe('CustomFormFieldComponent — bound placeholder', () => {
  it('shows a label set after the field was created', async () => {
    TestBed.configureTestingModule({
      imports: [BoundPlaceholderHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(BoundPlaceholderHostComponent);
    await fixture.whenStable();
    const label = () => (fixture.nativeElement as HTMLElement).querySelector('label')?.textContent?.trim();
    expect(label()).toBeUndefined();

    fixture.componentInstance.label.set('Username');
    await fixture.whenStable();
    await new Promise(r => setTimeout(r));
    await fixture.whenStable();
    expect(label()).toBe('Username');
  });
});

// WCAG 4.1.2 / 1.3.1: the floating label names the input. It was
// aria-hidden, and Chromium then gives the input no name at all: a hidden
// <label for> also stops the placeholder from naming it (Add Org, Add
// Space, Edit Org and Space, Invite). The required star is hidden instead;
// the input says it is required with aria-required.
@Component({
  standalone: true,
  imports: [CustomFormFieldComponent, AppInputDirective],
  template: `<app-form-field><input appInput placeholder="Organization Name" required></app-form-field>`,
})
class RequiredFieldHostComponent {}

describe('CustomFormFieldComponent — label names the input', () => {
  it('is a label for the input that assistive tech reads, without the star', async () => {
    TestBed.configureTestingModule({
      imports: [RequiredFieldHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(RequiredFieldHostComponent);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector('input') as HTMLInputElement;
    const label = el.querySelector('label') as HTMLLabelElement;

    expect(label.htmlFor).toBe(input.id);
    expect(label.closest('[aria-hidden="true"]')).toBeNull();
    expect(input.getAttribute('aria-required')).toBe('true');
    // The text a screen reader takes from the label: hidden parts left out.
    const read = label.cloneNode(true) as HTMLElement;
    read.querySelectorAll('[aria-hidden="true"]').forEach(n => n.remove());
    expect(read.querySelector('[aria-label]')).toBeNull();
    expect(read.textContent?.trim()).toBe('Organization Name');
    // The star is still drawn.
    expect(label.textContent).toContain('*');
  });
});

// A form can make a field required with Validators.required alone, with no
// required attribute (the CF endpoint's Name). It is still required: the
// star shows and the input says so.
@Component({
  standalone: true,
  imports: [ReactiveFormsModule, CustomFormFieldComponent, AppInputDirective],
  template: `<app-form-field><input appInput placeholder="Name" [formControl]="name"></app-form-field>`,
})
class ValidatorRequiredHostComponent {
  name = new FormControl('', Validators.required);
}

describe('CustomFormFieldComponent — required by a validator', () => {
  it('marks the field required', async () => {
    TestBed.configureTestingModule({
      imports: [ValidatorRequiredHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(ValidatorRequiredHostComponent);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('input')!.getAttribute('aria-required')).toBe('true');
    expect(el.querySelector('label')!.textContent).toContain('*');
  });
});

// aria-describedby named a "-hint" element on every input, also when the
// field had no hint. It now names the hint while it is shown, and the error
// while there is one: what a screen reader reads after the field's name.
@Component({
  standalone: true,
  imports: [ReactiveFormsModule, CustomFormFieldComponent, AppInputDirective],
  template: `
    <app-form-field [hintLabel]="hint"><input appInput id="described" placeholder="Name" [formControl]="name"></app-form-field>
  `,
})
class DescribedHostComponent {
  hint = '';
  name = new FormControl('', Validators.required);
}

describe('CustomFormFieldComponent — aria-describedby', () => {
  async function setup(hint: string) {
    TestBed.configureTestingModule({
      imports: [DescribedHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(DescribedHostComponent);
    fixture.componentInstance.hint = hint;
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector('input')!;
    const described = () => (input.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
      .map(id => el.querySelector(`#${id}`)?.textContent?.trim());
    return { fixture, input, described };
  }

  it('names nothing when the field has no hint and no error', async () => {
    const { input } = await setup('');
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });

  it('names the hint while it is shown', async () => {
    const { described } = await setup('Your name');
    expect(described()).toEqual(['Your name']);
  });

  it('names the error while there is one', async () => {
    const { fixture, input, described } = await setup('Your name');
    input.value = 'x';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(described()).toEqual(['This field is required']);
  });
});

// With no aria-invalid, WebKit falls back to the native :invalid of an empty
// required input, and VoiceOver says "invalid data" before the user has typed.
// A select in a form field showed its error text, but the combobox was not
// marked invalid nor pointed at the text: the field set these on native
// inputs only.
@Component({
  standalone: true,
  imports: [ReactiveFormsModule, CustomFormFieldComponent, CustomSelectComponent, CustomOptionComponent],
  template: `
    <app-form-field hintLabel="Where it runs">
      <app-select id="cf" placeholder="Cloud Foundry" [formControl]="cf"><app-option value="a">CF A</app-option></app-select>
    </app-form-field>
  `,
})
class SelectFieldHostComponent {
  cf = new FormControl<string | null>(null, Validators.required);
}

describe('CustomFormFieldComponent — a select', () => {
  it('marks the combobox invalid and points it at the error, else at the hint', async () => {
    TestBed.configureTestingModule({
      imports: [SelectFieldHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(SelectFieldHostComponent);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const combobox = el.querySelector('[role="combobox"]')!;
    const described = () => (combobox.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
      .map(id => el.querySelector(`#${id}`)?.textContent?.trim());

    expect(combobox.getAttribute('aria-invalid')).toBeNull();
    expect(described()).toEqual(['Where it runs']);

    const cf = fixture.componentInstance.cf;
    cf.markAsDirty();
    cf.setValue(null);
    await fixture.whenStable();
    expect(combobox.getAttribute('aria-invalid')).toBe('true');
    expect(described()).toEqual(['This field is required']);

    cf.setValue('a');
    await fixture.whenStable();
    expect(combobox.getAttribute('aria-invalid')).toBeNull();
    expect(described()).toEqual(['Where it runs']);
  });
});

describe('CustomFormFieldComponent — aria-invalid', () => {
  it('is "false" on a field that shows no error, "true" once it does', async () => {
    TestBed.configureTestingModule({
      imports: [ProjectedErrorHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(ProjectedErrorHostComponent);
    await fixture.whenStable();
    const input = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    expect(input.getAttribute('aria-invalid')).toBe('false');

    input.value = 'taken';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
});

// The focus outline is drawn round the field's row. A 36px icon button in
// the suffix made the row taller than the label's box, so the outline's top
// edge ran up through the floating label. Layout does not exist in the unit
// tests, so this pins the class that cancels the extra height.
@Component({
  standalone: true,
  imports: [CustomFormFieldComponent, AppInputDirective],
  template: `<app-form-field><input appInput placeholder="Password"><button matSuffix type="button" class="btn-icon" aria-label="Show"></button></app-form-field>`,
})
class SuffixButtonHostComponent {}

describe('CustomFormFieldComponent — suffix height', () => {
  it('does not let a tall suffix grow the row above the label', async () => {
    TestBed.configureTestingModule({
      imports: [SuffixButtonHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(SuffixButtonHostComponent);
    await fixture.whenStable();
    const suffix = (fixture.nativeElement as HTMLElement).querySelector('.form-field-suffix') as HTMLElement;
    expect(suffix.querySelector('button')).not.toBeNull();
    expect(suffix.classList).toContain('-my-2');
  });

  // At 1.8em a "g" or "p" in the label ran into the outline.
  it('lifts the label clear of the outline', async () => {
    TestBed.configureTestingModule({
      imports: [SuffixButtonHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(SuffixButtonHostComponent);
    await fixture.whenStable();
    const label = (fixture.nativeElement as HTMLElement).querySelector('label') as HTMLElement;
    expect(label.classList).toContain('-translate-y-[2em]');
  });
});

// The floating label is drawn above the field's row. With no room kept for
// it, it lay over what comes before the field: the "Unlimited" boxes of the
// quota forms at 200 % zoom (WCAG 1.4.4), a line of help on Create Route.
// Layout does not exist in the unit tests, so this pins the class.
@Component({
  standalone: true,
  imports: [CustomFormFieldComponent, AppInputDirective],
  template: `<app-form-field [floatLabel]="float()"><input appInput [placeholder]="label()"></app-form-field>`,
})
class LabelRoomHostComponent {
  readonly float = signal<'always' | 'never' | 'auto'>('always');
  readonly label = signal('Host');
}

describe('CustomFormFieldComponent — room for the label', () => {
  const room = async (float: 'always' | 'never' | 'auto', label = 'Host') => {
    TestBed.configureTestingModule({
      imports: [LabelRoomHostComponent],
      providers: [provideZonelessChangeDetection()],
    });
    const fixture = TestBed.createComponent(LabelRoomHostComponent);
    fixture.componentInstance.float.set(float);
    fixture.componentInstance.label.set(label);
    await fixture.whenStable();
    return (fixture.nativeElement as HTMLElement).querySelector('.custom-form-field')!.classList.contains('pt-5');
  };

  it('keeps room above the field for a label that floats', async () => {
    expect(await room('always')).toBe(true);
  });

  it('keeps it before the label floats, so the field does not jump on focus', async () => {
    expect(await room('auto')).toBe(true);
  });

  it('keeps none for a label that never floats, or no label', async () => {
    expect(await room('never')).toBe(false);
    TestBed.resetTestingModule();
    expect(await room('always', '')).toBe(false);
  });
});
