import { Component, ViewEncapsulation, computed, inject } from '@angular/core';
import { LoginPageComponent, StratosLoginComponent } from '@stratosui/core';
import { StratosBrandingService } from '@stratosui/theme';

@StratosLoginComponent()
@Component({
selector: 'app-acme-login',
  templateUrl: './acme-login.component.html',
  styleUrls: ['./acme-login.component.scss'],
  encapsulation: ViewEncapsulation.None,
  standalone: false
})
export class AcmeLoginComponent extends LoginPageComponent {
  private readonly brandingService = inject(StratosBrandingService);

  readonly copyright = computed(() => this.brandingService.getCopyrightText());
}
