import {
  Component,
  ElementRef,
  AfterContentInit,
  Directive,
  ChangeDetectorRef,
  OnDestroy,
  AfterViewInit,
  inject,
  ChangeDetectionStrategy,
  forwardRef,
  contentChildren,
  input,
  contentChild,
  signal,
  DestroyRef,
  effect
} from "@angular/core";
import { outputToObservable, takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormControl, NgControl, Validators } from "@angular/forms";

import { CustomSelectComponent } from "../custom-select/custom-select.component";
import { StepComponent } from "../stepper/step/step.component";

/*
 * FormControl + signal bridge pattern (FWT-956)
 * ──────────────────────────────────────────────
 * The signal-native detail / list / stepper primitives consume validity,
 * value, and disabled state as Angular signals. Forms in this codebase still
 * use Angular's `FormControl` / `FormGroup` (not switching to a custom
 * primitive — see design-doc Q4). Bridge between the two using `toSignal`:
 *
 *   import { toSignal } from '@angular/core/rxjs-interop';
 *
 *   class MyForm {
 *     form = new FormGroup({
 *       email: new FormControl('', [Validators.required, Validators.email]),
 *     });
 *     // Reactive validity for buttons / step handles / detail actions:
 *     valid = toSignal(this.form.statusChanges.pipe(map(() => this.form.valid)),
 *                      { initialValue: this.form.valid });
 *     // Reactive value when the consumer needs to react (e.g. enabling a
 *     // dependent field, re-running validators):
 *     value = toSignal(this.form.valueChanges, { initialValue: this.form.value });
 *
 *     // Compose into <app-signal-detail> headerActions / SignalStepHandle:
 *     headerActions = [{
 *       label: 'Save',
 *       primary: true,
 *       disabled: computed(() => !this.valid()),
 *       invoke: async () => {
 *         if (!this.valid()) return;
 *         await this.service.save(this.form.getRawValue());
 *       },
 *     }];
 *   }
 *
 * The bridge is intentionally one-way (form → signal). For two-way binding
 * the FormControl is still the source of truth — write back via
 * `formControl.setValue(...)`, not the signal.
 *
 * NOTE on `<app-form-field>` itself: this is a Tailwind-styled wrapper that
 * also shims Material's `<mat-form-field>` / `[matInput]` / `[mat-button]`
 * selectors so legacy templates continue to compile after Material was
 * removed. The wrapper does NOT need any signal-handle plumbing — it works
 * with any `NgControl` (FormControl, NgModel) via the projected content
 * directive resolution.
 */

@Component({
  selector: "app-form-field",
  templateUrl: "./custom-form-field.component.html",
  styleUrls: ["./custom-form-field.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [],
  host: { class: "block" },
})
export class CustomFormFieldComponent
  implements AfterContentInit, AfterViewInit, OnDestroy
{
  readonly appearance = input<"legacy" | "standard" | "fill" | "outline">("standard");
  readonly color = input<"primary" | "accent" | "warn">("primary");
  readonly floatLabel = input<"always" | "never" | "auto">("always");
  readonly hideRequiredMarker = input(false);
  readonly hintLabel = input("");

  /**
   * When true, the prefix/infix/suffix flex row shrinks to its content
   * (`w-max`) instead of filling the host (`w-full`). The underline below
   * the row keeps the host's width — so a consumer can set e.g.
   * `<app-form-field class="w-1/2" [fitContent]="true">` to get a
   * content-width trigger sitting above a 50% underline.
   */
  readonly fitContent = input(false);

  // A field holds an input or a select, with or without a form control, so
  // none of these is required.
  readonly inputElement = contentChild(forwardRef(() => AppInputDirective), { read: ElementRef });
  readonly selectComponent = contentChild(CustomSelectComponent);
  readonly ngControl = contentChild(NgControl);

  /**
   * The `<app-error>` children the form renders right now. Forms wrap each
   * in `@if (control.hasError(...))`; while any is rendered, the error line
   * shows them instead of the stock `errorMessage`.
   */
  readonly projectedErrors = contentChildren(forwardRef(() => AppErrorComponent));

  public focused = false;
  public hasValue = false;
  readonly placeholder = signal("");
  public errorMessage = "";
  public isRequired = false;
  public inputId = "";

  private destroyRef = inject(DestroyRef);
  private isInitialized = false;
  // The stepper step this field is in, if any.
  private step = inject(StepComponent, { optional: true });

  private readonly stepErrorsShown = effect(() => {
    if (this.step?.showErrors() && this.isInitialized) {
      this.updateErrorMessage();
      this.updateAriaAttributes();
      this.cdr.markForCheck();
    }
  });

  private cdr = inject(ChangeDetectorRef);
  private placeholderObserver?: MutationObserver;

  ngAfterContentInit() {
    // Handle app-select components
    const selectComponent = this.selectComponent();
    const inputElement = this.inputElement();
    if (selectComponent) {
      this.placeholder.set(selectComponent.placeholder() || "");
      this.isRequired = selectComponent.required();
      this.inputId =
        selectComponent.id() ||
        selectComponent.name() ||
        `form-field-${Math.random().toString(36).substr(2, 9)}`;

      // Set select id if not present
      if (!selectComponent.id()) {
        selectComponent.id.set(this.inputId);
      }

      // Monitor select value changes
      outputToObservable(selectComponent.valueChange)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(() => {
          this.hasValue =
            selectComponent.selectedValue != null &&
            (Array.isArray(selectComponent.selectedValue)
              ? selectComponent.selectedValue.length > 0
              : true);
          this.cdr.detectChanges();
        });

      // Initial value check
      this.hasValue =
        selectComponent.selectedValue != null &&
        (Array.isArray(selectComponent.selectedValue)
          ? selectComponent.selectedValue.length > 0
          : true);
    }
    // Handle native input/textarea/select elements
    else if (inputElement) {
      const input = inputElement.nativeElement;
      this.placeholder.set(input.placeholder || "");
      // The placeholder is the label. A bound placeholder can arrive after
      // this read (the Connect dialog's credentials name their fields from
      // the endpoint type), so follow it.
      this.placeholderObserver = new MutationObserver(() => {
        this.placeholder.set(input.placeholder || "");
      });
      this.placeholderObserver.observe(input, { attributes: true, attributeFilter: ["placeholder"] });
      this.isRequired = input.required;
      this.inputId =
        input.id || `form-field-${Math.random().toString(36).substr(2, 9)}`;

      // Set input id if not present for label association
      if (!input.id) {
        input.id = this.inputId;
      }

      // Add ARIA attributes for accessibility
      if (this.isRequired) {
        input.setAttribute("aria-required", "true");
      }

      // Listen for focus/blur events
      input.addEventListener("focus", () => {
        this.focused = true;
        this.cdr.detectChanges();
      });

      input.addEventListener("blur", () => {
        this.focused = false;
        this.updateErrorMessage();
        this.cdr.detectChanges();
      });

      // Listen for value changes
      input.addEventListener("input", () => {
        this.hasValue = input.value.length > 0;
        this.updateErrorMessage();
        this.cdr.detectChanges();
      });

      // Initial value check
      this.hasValue = input.value.length > 0;
    }

    // Listen to form control status changes if available
    const ngControl = this.ngControl();
    if (ngControl && ngControl.statusChanges) {
      ngControl.statusChanges
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(() => {
          this.updateErrorMessage();
          this.updateAriaAttributes();
          this.cdr.detectChanges();
        });
    }

    this.isInitialized = true;
  }

  ngAfterViewInit() {
    // Perform initial error check and ARIA update after view is fully initialized
    // This ensures all DOM elements and form controls are ready
    if (this.isInitialized) {
      // Re-read required state now that bindings from projected content have
      // been applied. A form can require a field by its validator alone.
      const inputElement = this.inputElement();
      if (inputElement) {
        this.isRequired = inputElement.nativeElement.required
          || !!this.ngControl()?.control?.hasValidator(Validators.required);
        if (this.isRequired) {
          inputElement.nativeElement.setAttribute("aria-required", "true");
        }
      }
      this.updateErrorMessage();
      this.updateAriaAttributes();
      this.cdr.detectChanges();
    }
  }

  ngOnDestroy() {
    this.placeholderObserver?.disconnect();
  }

  /**
   * The floating label is drawn above the field's row, so the field keeps
   * room for it. Also while the label does not float yet: the field must
   * not jump when it takes the focus. A select shows its own label.
   */
  get keepsLabelRoom(): boolean {
    return !!this.placeholder() && !this.selectComponent() && this.floatLabel() !== "never";
  }

  get shouldFloatLabel(): boolean {
    const floatLabel = this.floatLabel();
    return (
      floatLabel === "always" ||
      (floatLabel === "auto" && (this.focused || this.hasValue))
    );
  }

  // An error shows once the value has changed, or once Next was pressed on
  // the step this field is in, so an untouched empty field shows it too.
  get isInvalid(): boolean {
    const ngControl = this.ngControl();
    if (!ngControl) return false;
    return !!(ngControl.invalid && (ngControl.dirty || this.step?.showErrors()));
  }

  get isValid(): boolean {
    const ngControl = this.ngControl();
    if (!ngControl) return false;
    return !!(ngControl.valid && ngControl.dirty);
  }

  get isDisabled(): boolean {
    const ngControl = this.ngControl();
    if (!ngControl) return false;
    return !!ngControl.disabled;
  }

  get hasPrefix(): boolean {
    // This will be set by parent component if prefix is provided
    return false; // Override in template with content projection check
  }

  /**
   * Tailwind class string for prefix and suffix containers. Replaces the
   * SCSS `.form-field-prefix` / `.form-field-suffix` parent-state-driven
   * color rules so the same logic lives in one place (the template binding)
   * instead of being split between SCSS descendant combinators and the host
   * class list.
   */
  get prefixSuffixColorClasses(): string {
    if (this.isInvalid) return "text-danger";
    if (this.isValid) return "text-success";
    if (this.focused) return "text-input-focus-border";
    return "text-content-muted";
  }

  /**
   * Tailwind class string for the underline bar (standard / legacy
   * appearances). Replaces the SCSS `.form-field-underline` rules.
   */
  get underlineColorClasses(): string {
    if (this.isInvalid) return "bg-danger";
    if (this.isValid) return "bg-success";
    if (this.focused) return "bg-transparent";
    return "bg-input-border";
  }

  /**
   * Tailwind class string for the focus-ripple overlay. Replaces the SCSS
   * `.form-field-ripple` color + scale-on-focus rules.
   */
  get rippleColorClasses(): string {
    const transform = this.focused ? "scale-x-100" : "scale-x-0";
    let bg: string;
    const color = this.color();
    if (this.isInvalid || color === "warn") bg = "bg-danger";
    else if (this.isValid) bg = "bg-success";
    else if (color === "accent") bg = "bg-accent";
    else bg = "bg-input-focus-border";
    return `${bg} ${transform}`;
  }

  /**
   * Tailwind class string for the floating label. Encodes layout, size,
   * and state-dependent color in one binding so the SCSS doesn't need any
   * rules for the label anymore.
   */
  get labelClasses(): string {
    const base =
      "absolute left-0 top-1 pointer-events-none select-none origin-top-left";
    const sizing = this.shouldFloatLabel
      ? "-translate-y-[2em] text-xs font-medium"
      : "text-base leading-tight";
    let color: string;
    if (this.isInvalid) {
      color = "text-danger";
    } else if (this.isValid) {
      color = "text-success";
    } else if (this.focused) {
      color = "text-input-focus-border";
    } else if (this.shouldFloatLabel) {
      color = "text-primary";
    } else {
      color = "text-input-placeholder";
    }
    return `${base} ${sizing} ${color}`;
  }

  private updateErrorMessage(): void {
    const ngControl = this.ngControl();
    if (!ngControl || !ngControl.errors) {
      this.errorMessage = "";
      return;
    }

    const errors = ngControl.errors;

    if (errors["required"]) {
      this.errorMessage = "This field is required";
    } else if (errors["email"]) {
      this.errorMessage = "Please enter a valid email address";
    } else if (errors["minlength"]) {
      this.errorMessage = `Minimum length is ${errors["minlength"].requiredLength} characters`;
    } else if (errors["maxlength"]) {
      this.errorMessage = `Maximum length is ${errors["maxlength"].requiredLength} characters`;
    } else if (errors["min"]) {
      this.errorMessage = `Minimum value is ${errors["min"].min}`;
    } else if (errors["max"]) {
      this.errorMessage = `Maximum value is ${errors["max"].max}`;
    } else if (errors["pattern"]) {
      this.errorMessage = "Please enter a valid format";
    } else {
      // Generic error message for custom validators
      const firstError = Object.keys(errors)[0];
      this.errorMessage = errors[firstError]?.message || "Invalid value";
    }
  }

  private updateAriaAttributes(): void {
    // The line under the field: its error while there is one, else its hint.
    const describedBy = this.isInvalid ? `${this.inputId}-error` : this.hintLabel() ? `${this.inputId}-hint` : null;

    // A select sets these on its combobox, the element that has focus.
    const select = this.selectComponent();
    if (select) {
      select.invalid.set(this.isInvalid);
      select.describedBy.set(describedBy);
      return;
    }

    const inputElement = this.inputElement();
    if (!inputElement) return;

    const input = inputElement.nativeElement;
    if (describedBy) {
      input.setAttribute("aria-describedby", describedBy);
    } else {
      input.removeAttribute("aria-describedby");
    }

    if (this.isInvalid) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-errormessage", `${this.inputId}-error`);
    } else {
      // "false", not absent: without it WebKit falls back to the native
      // :invalid of an empty required input and VoiceOver says "invalid
      // data" before the user has typed.
      input.setAttribute("aria-invalid", "false");
      input.removeAttribute("aria-errormessage");
    }
  }
}

@Component({
  selector: "mat-icon",
  template: '<i class="material-icons" aria-hidden="true"><ng-content></ng-content></i>',
  styleUrls: ["./custom-form-field.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class CustomFormFieldIconComponent {
  readonly fontSet = input("material-icons");
  readonly fontIcon = input<string>();
  readonly svgIcon = input<string>();
}

@Component({
  selector: "[mat-icon-button]",
  template: "<ng-content></ng-content>",
  styleUrls: ["./custom-form-field.component.scss"],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: "mat-icon-button",
    "[class.mat-button-disabled]": "disabled()",
    "[attr.disabled]": "disabled() || null",
  },
})
export class CustomIconButtonDirective {
  readonly disabled = input(false);
  readonly color = input<"primary" | "accent" | "warn">("primary");
}

@Component({
  selector: "[mat-button]",
  template: "<ng-content></ng-content>",
  styleUrls: ["./custom-form-field.component.scss"],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: "mat-button",
    "[class.mat-button-disabled]": "disabled()",
    "[attr.disabled]": "disabled() || null",
  },
})
export class CustomButtonDirective {
  readonly disabled = input(false);
  readonly color = input<"primary" | "accent" | "warn">("primary");
}

@Directive({
  selector: "[matInput]",
  standalone: true,
  host: {
    class: "mat-input-element",
  },
})
export class MatInputDirective {
  readonly formControl = input<FormControl<any>>();
  readonly formControlName = input<string>();
}

@Directive({
  selector: "[appInput]",
  standalone: true,
  host: {
    class: "mat-input-element app-input-element",
  },
})
export class AppInputDirective {
  readonly formControl = input<FormControl<any>>();
  readonly formControlName = input<string>();
}

@Component({
  selector: "[matSuffix]",
  template: "",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: "mat-form-field-suffix",
  },
})
export class MatSuffixDirective {}

@Component({
  selector: "app-label",
  template:
    '<label class="mat-form-field-label" [attr.for]="labelFor()"><ng-content></ng-content></label>',
  styleUrls: ["./custom-form-field.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class MatLabelComponent {
  readonly labelFor = input("");
}

@Component({
  selector: "app-error",
  template:
    '<div class="mat-error text-xs text-danger mt-1"><ng-content></ng-content></div>',
  styleUrls: ["./custom-form-field.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class AppErrorComponent {}

@Component({
  selector: "mat-error",
  template:
    '<div class="mat-error text-xs text-danger mt-1"><ng-content></ng-content></div>',
  styleUrls: ["./custom-form-field.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class MatErrorComponent {}
