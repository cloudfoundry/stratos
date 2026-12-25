import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, signal, inject, Injector, runInInjectionContext, ChangeDetectionStrategy } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { AbstractControl, ReactiveFormsModule, ValidatorFn, Validators, FormControl, FormGroup } from '@angular/forms';
import { AuthDataService } from '@stratosui/store';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { APP_TITLE } from '../../../core/core.types';
import { LocalAdminSetupData, UaaSetupDataService } from '../../../core/uaa-setup-data.service';
import { SETUP_NOT_CONFIRMED_MESSAGE, waitForSetupConfirmed } from '../setup-confirmation';
import { SignalStepHandle } from '../../../shared/components/stepper/step/step.component';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { ShowPageHeaderComponent } from '../../../shared/components/page-header/show-page-header/show-page-header.component';
import { SteppersComponent } from '../../../shared/components/stepper/steppers/steppers.component';
import { StepComponent } from '../../../shared/components/stepper/step/step.component';
import { LoadingPageComponent } from '../../../shared/components/loading-page/loading-page.component';
import { ProductNameComponent } from '../../../shared/components/product-name.ccomponent';
import { ShowHideButtonComponent } from '../../../core/show-hide-button/show-hide-button.component';
import { SetupTokenFieldComponent } from '../setup-token-field/setup-token-field.component';
import { ErrorForDirective } from '../../../shared/components/error-for.directive';

// Typed form interface for local account password form
interface LocalAccountForm {
  adminPassword: FormControl<string>;
  adminPasswordConfirm: FormControl<string>;
}

@Component({
selector: 'app-local-account-wizard',
  templateUrl: './local-account-wizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    PageHeaderComponent,
    ShowPageHeaderComponent,
    SteppersComponent,
    StepComponent,
    LoadingPageComponent,
    ProductNameComponent,
    ShowHideButtonComponent,
    SetupTokenFieldComponent,
    ErrorForDirective
  ]
})
export class LocalAccountWizardComponent implements OnInit {

  private injector = inject(Injector);
  private authData = inject(AuthDataService);
  private uaaSetupData = inject(UaaSetupDataService);
  public title = inject(APP_TITLE);

  passwordForm!: FormGroup;
  validateLocalAuthForm!: Observable<boolean>;
  applyingSetup = signal<boolean>(false);
  signalHandle!: SignalStepHandle;

  showPassword: boolean[] = [];

  ngOnInit() {
    this.passwordForm = new FormGroup<LocalAccountForm>({
      adminPassword: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      adminPasswordConfirm: new FormControl('', { nonNullable: true, validators: [Validators.required] })
    }, { validators: this.passwordMatchValidator() });

    this.validateLocalAuthForm = this.passwordForm.statusChanges.pipe(
      map(() => this.passwordForm.valid)
    );

    // toSignal requires an injection context; ngOnInit runs outside one,
    // so wrap with runInInjectionContext using the injected Injector.
    const validSignal = runInInjectionContext(this.injector, () =>
      toSignal(this.validateLocalAuthForm, { initialValue: this.passwordForm.valid })
    );
    // A required setup token must be typed before the step can finish.
    void this.uaaSetupData.loadTokenRequirement();
    const tokenOk = computed(() => !this.uaaSetupData.tokenRequired() || !!this.uaaSetupData.setupToken());
    this.signalHandle = {
      valid: computed(() => validSignal() && tokenOk()),
      submit: () => this.next(),
    };
  }

  passwordMatchValidator(): ValidatorFn {
    return (control: AbstractControl): { [key: string]: boolean } | null => {
      const password = control.get('adminPassword');
      const confirmPassword = control.get('adminPasswordConfirm');

      if (!password || !confirmPassword) {
        return null;
      }

      if (password.value !== confirmPassword.value) {
        return { passwordMismatch: true };
      }

      return null;
    };
  }

  next = async (): Promise<void> => {
    const data: LocalAdminSetupData = {
      local_admin_password: this.passwordForm.controls.adminPassword.value,
    };

    this.applyingSetup.set(true);
    try {
      // Await this save and read the state it left behind rather than a
      // replayed stream, which still holds the previous state.
      await this.uaaSetupData.saveConfig(data);
      const saved = this.uaaSetupData.state();
      if (saved.error) {
        throw new Error(saved.message || 'Failed to apply local account setup');
      }
      if (!await waitForSetupConfirmed(this.authData)) {
        throw new Error(SETUP_NOT_CONFIRMED_MESSAGE);
      }
    } catch (err) {
      // Clear the overlay so the stepper's error is visible.
      this.applyingSetup.set(false);
      throw err;
    }
    // Do a hard reload of the app
    const loc = window.location;
    const reload = loc.protocol + '//' + loc.host;
    window.location.assign(reload);
  };

}
