import { NgModule } from '@angular/core';

import { ExtensionService } from '../../core/src/core/extension/extension-service';
import { EntityCatalogModule } from '../../store/src/entity-catalog.module';
import { AppCardComponent } from './features/app-card/app-card.component';
import { AppTabComponent } from './features/app-tab/app-tab.component';
import { generateVulnscanEntities } from './vulnscan-endpoint';

@NgModule({
  imports: [
    EntityCatalogModule.forFeature(generateVulnscanEntities),
    ExtensionService.declare([
      AppTabComponent,
      AppCardComponent,
    ]),
  ],
})
export class VulnscanPackageModule { }
