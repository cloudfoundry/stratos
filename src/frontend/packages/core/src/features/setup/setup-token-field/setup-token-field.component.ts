import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { UaaSetupDataService } from '../../../core/uaa-setup-data.service';
import { ShowHideButtonComponent } from '../../../core/show-hide-button/show-hide-button.component';

/**
 * The setup token field. Jetstream writes a token to its server log when
 * first-run setup is open, and the setup requests need it. The field is shown
 * only when Jetstream says a token is required.
 */
@Component({
  selector: 'app-setup-token-field',
  standalone: true,
  imports: [ShowHideButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (setup.tokenRequired()) {
      <div class="form-field">
        <label class="form-label" for="setupToken">Setup token</label>
        <div class="relative">
          <input
            id="setupToken"
            class="input pr-10"
            placeholder="Setup token"
            autocomplete="off"
            [type]="show ? 'text' : 'password'"
            [value]="setup.setupToken()"
            (input)="setup.setSetupToken($any($event.target).value)">
          <div class="absolute inset-y-0 right-0 flex items-center pr-3">
            <app-show-hide-button (changed)="show = $event"></app-show-hide-button>
          </div>
        </div>
        <p class="text-sm text-content-text mt-1">
          The setup token is in the console's server log, or is the value of SETUP_TOKEN if one was set.
        </p>
      </div>
    }
  `,
})
export class SetupTokenFieldComponent {
  protected readonly setup = inject(UaaSetupDataService);
  protected show = false;
}
