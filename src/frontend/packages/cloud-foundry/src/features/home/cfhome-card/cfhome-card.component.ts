import { CommonModule } from '@angular/common';
import { Component, ChangeDetectionStrategy, computed, inject, Injector, input, OnDestroy, Signal, signal } from '@angular/core';
import { Router } from '@angular/router';
import { EMPTY, Observable, of } from 'rxjs';
import { catchError, endWith, filter, ignoreElements, map, take } from 'rxjs/operators';
import { EndpointDataRegistry } from '../../../services/endpoint-data/endpoint-data.registry';
import { EndpointDataService } from '../../../services/endpoint-data/endpoint-data.service';
import { stAppToAPIResource } from '../../../services/endpoint-data/st-app-adapter';

import { BASE_REDIRECT_QUERY } from '@stratosui/core';
import { EndpointModel, APIResource, observeSignal } from '@stratosui/store';
import { IApp } from '../../../cf-api.types';
import {
  ApplicationDeploySourceTypes,
  AUTO_SELECT_DEPLOY_TYPE_ENDPOINT_PARAM,
  AUTO_SELECT_DEPLOY_TYPE_URL_PARAM } from '../../applications/deploy-application/deploy-application-steps.types';
import {
  AUTO_SELECT_CF_URL_PARAM,
  IAppTileData } from '../../applications/new-application-base-step/new-application-base-step.component';
import { ActiveRouteCfOrgSpace } from '../../cf/cf-page.types';
import { CloudFoundryEndpointService } from '../../cf/services/cloud-foundry-endpoint.service';
import { HomePageCardLayout, HomePageEndpointCard, ITileConfig } from '@stratosui/core';
import { TileGridComponent } from '@stratosui/core';
import { TileGroupComponent } from '@stratosui/core';
import { TileComponent } from '@stratosui/core';
import { CardNumberMetricComponent } from '@stratosui/core';
import { CardCfRecentAppsComponent } from '../card-cf-recent-apps/card-cf-recent-apps.component';
import { TileSelectorComponent } from '@stratosui/core';

// The error tags of the service's summary requests (orgs, apps, routes).
const SUMMARY_COUNTS = ['orgs', 'apps', 'routes'];

@Component({
  selector: 'app-cfhome-card',
  templateUrl: './cfhome-card.component.html',
  styleUrls: ['./cfhome-card.component.scss'],
  providers: [
    { provide: ActiveRouteCfOrgSpace, useValue: null },
    CloudFoundryEndpointService,
    ApplicationDeploySourceTypes,
  ],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    TileGridComponent,
    TileGroupComponent,
    TileComponent,
    CardNumberMetricComponent,
    CardCfRecentAppsComponent,
    TileSelectorComponent,
  ]
})
export class CFHomeCardComponent implements HomePageEndpointCard, OnDestroy {
  private router = inject(Router);
  private registry = inject(EndpointDataRegistry);
  private injector = inject(Injector);

  // Set by load(); the template and the derived state below read it.
  readonly endpointDataService = signal<EndpointDataService | null>(null);

  readonly layout = input<HomePageCardLayout>();
  // 1x1 until the home page sets a layout.
  readonly cardLayout = computed(() => this.layout() ?? new HomePageCardLayout(1, 1));

  readonly endpoint = input<EndpointModel>();

  // The home page sets the endpoint before load() or the template reads
  // this. A registered endpoint always carries a guid; it is only optional
  // on the shared EndpointModel shape.
  readonly guid = computed(() => this.endpoint()?.guid ?? '');
  readonly cardLoaded = computed(() => this.endpointDataService() !== null);
  readonly recentAppsRows = computed(() => {
    const layout = this.cardLayout();
    if (layout.x > 2) {
      return 0;
    } else if (layout.y > 1) {
      return 5;
    } else if (layout.x === 2) {
      return 7;
    }
    return 10;
  });
  readonly showDeployAppTiles = computed(() => this.cardLayout().x === 1 && this.cardLayout().y === 1);

  // A count whose summary request failed is null (the tile shows "-"), not
  // the 0 the service starts with.
  private readonly failedCounts = computed(() => new Set(
    (this.endpointDataService()?.errors() ?? [])
      .filter(e => SUMMARY_COUNTS.includes(e.resource)).map(e => e.resource)));
  readonly appCount = computed(() => this.failedCounts().has('apps') ? null : this.endpointDataService()?.appCount());
  readonly orgCount = computed(() => this.failedCounts().has('orgs') ? null : this.endpointDataService()?.orgCount());
  readonly routeCount = computed(() => this.failedCounts().has('routes') ? null : this.endpointDataService()?.routeCount());
  // Why a count failed to load, shown under the tiles.
  readonly failureReason = computed(() => this.endpointDataService()?.errors()
    .find(e => SUMMARY_COUNTS.includes(e.resource))?.message);

  // Follows the service's recent-apps signal, so the list picks up the app
  // mutators (start/stop, create, delete) without another load().
  readonly allApps = computed<APIResource<IApp>[]>(() =>
    this.endpointDataService()?.recentApps().map(app => stAppToAPIResource(app)) ?? []);
  // Only once a load has succeeded: before then appCount is just the default 0.
  readonly hasNoApps = computed(() => {
    const eds = this.endpointDataService();
    return !!eds && eds.lastFetched() !== null && eds.appCount() === 0;
  });
  public tileSelectorConfig: Signal<ITileConfig<IAppTileData>[]>;

  constructor() {
    const appDeploySourceTypes = inject(ApplicationDeploySourceTypes);
    this.tileSelectorConfig = computed(() => appDeploySourceTypes.types().map(type =>
      // strict: every SourceType in types defines a graphic (the
      // base types and the SCM-derived entries all set one); the field is
      // only optional on the shared SourceType interface.
      new ITileConfig<IAppTileData>(type.name, type.graphic!, {
        type: 'deploy',
        subType: type.id,
        ...(type.endpointGuid ? { endpointGuid: type.endpointGuid } : {}),
      })
    ));
  }

  // The selector's (selection) output is typed against the base ITileConfig
  // (and emits null on deselect); the tiles are built in this component with
  // IAppTileData, so the narrowing here is sound.
  set selectedTile(tile: ITileConfig | null) {
    if (tile && tile.data) {
      const data = tile.data as IAppTileData;
      const query: Record<string, string> = {
        [BASE_REDIRECT_QUERY]: `applications/new/${this.guid()}`,
        [AUTO_SELECT_CF_URL_PARAM]: this.guid(),
      };
      if (data.subType) { query[AUTO_SELECT_DEPLOY_TYPE_URL_PARAM] = data.subType; }
      if (data.endpointGuid) { query[AUTO_SELECT_DEPLOY_TYPE_ENDPOINT_PARAM] = data.endpointGuid; }
      this.router.navigate(`applications/${data.type}`.split('/'), { queryParams: query });
    }
  }

  load(): Observable<boolean> {
    const endpointDataService = this.registry.acquire(this.guid());
    this.endpointDataService.set(endpointDataService);

    if (endpointDataService.lastFetched() !== null) {
      return of(true);
    }
    // The last load failed, perhaps for another page while the endpoint was
    // not connected: ask again. That can fail too, and the card then says so.
    if (endpointDataService.loaded()) {
      return endpointDataService.load().pipe(
        ignoreElements(),
        catchError(() => EMPTY),
        endWith(true),
      );
    }
    // loaded settles on failure too, so a failed first load still lets the
    // card render its zero counts instead of waiting forever.
    return observeSignal(endpointDataService.loaded, this.injector).pipe(
      filter(Boolean),
      take(1),
      map(() => true),
    );
  }

  ngOnDestroy(): void {
    if (this.endpointDataService()) {
      this.registry.release(this.guid());
    }
  }

}
