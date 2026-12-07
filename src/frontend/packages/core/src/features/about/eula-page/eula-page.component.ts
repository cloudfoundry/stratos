import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { CustomTooltipDirective } from '../../../shared/components/custom-tooltip/custom-tooltip.directive';
import { RouterModule } from '@angular/router';

import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { CustomIconComponent } from '../../../shared/components/custom-material/custom-material.component';

@Component({
  selector: 'app-eula-page',
  templateUrl: './eula-page.component.html',
  standalone: true,
  imports: [
    CustomIconComponent,
    CustomTooltipDirective,
    RouterModule,
    PageHeaderComponent
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class EulaPageComponent {

  public breadcrumbs = [
    {
      breadcrumbs: [{ value: 'About', routerLink: '/about' }]
    }
  ];

  private readonly eula = httpResource.text(() => '/core/assets/eula.html');

  public readonly eulaHtml = computed(() => {
    if (this.eula.hasValue()) {
      return this.eula.value();
    }
    return this.eula.error() ? 'An error occurred retrieving the EULA' : '';
  });

}
