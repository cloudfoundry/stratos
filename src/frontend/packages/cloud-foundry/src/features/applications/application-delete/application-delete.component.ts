import { ChangeDetectionStrategy, Component, EffectRef, Injector, OnDestroy, Signal, WritableSignal, computed, effect, inject, runInInjectionContext, signal } from '@angular/core';
import { Router } from '@angular/router';

import {
  LoadingPageComponent,
  PageHeaderComponent,
  SignalStepHandle,
  StepComponent,
  SteppersComponent } from '@stratosui/core';
import {
  ApplicationService } from '@stratosui/cloud-foundry';

import { CfAppsSignalConfigService } from '../../../shared/signal-list-configs/app/cf-apps-signal-config.service';
import { CloudFoundryEndpointService } from '../../cf/services/cloud-foundry-endpoint.service';
import { AppDetailDataService } from '../app-detail-data.service';
import type { StRoute, StServiceCredentialBinding } from '../../../services/endpoint-data/stratos-types';
import { AppDeleteSelectionService } from '../app-delete-selection.service';
import { AppRoutesPickerComponent } from './app-routes-picker.component';
import { AppServiceBindingsPickerComponent } from './app-service-bindings-picker.component';

interface RelatedList<T> {
  items: WritableSignal<T[]>;
  state: WritableSignal<'loading' | 'loaded' | 'failed'>;
  // The first request has ended, either way.
  settled: WritableSignal<boolean>;
  // The step has something to pick or to say. It stays once shown: hiding the
  // step that the user is on would strand the wizard.
  hasStep: WritableSignal<boolean>;
  load: () => Promise<void>;
}

function relatedList<T>(fetch: () => Promise<T[]>): RelatedList<T> {
  const list: RelatedList<T> = {
    items: signal<T[]>([]),
    state: signal('loading'),
    settled: signal(false),
    hasStep: signal(false),
    load: async () => {
      list.state.set('loading');
      try {
        list.items.set(await fetch());
        list.state.set('loaded');
      } catch {
        list.state.set('failed');
      }
      if (list.state() === 'failed' || list.items().length > 0) {
        list.hasStep.set(true);
      }
      list.settled.set(true);
    },
  };
  return list;
}

@Component({
  selector: 'app-application-delete',
  templateUrl: './application-delete.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PageHeaderComponent,
    SteppersComponent,
    StepComponent,
    LoadingPageComponent,
    AppRoutesPickerComponent,
    AppServiceBindingsPickerComponent,
  ],
})
export class ApplicationDeleteComponent implements OnDestroy {
  private applicationService = inject(ApplicationService);
  private apps = inject(CfAppsSignalConfigService);
  private selection = inject(AppDeleteSelectionService);
  private dataService = inject(AppDetailDataService);
  private cfEndpointService = inject(CloudFoundryEndpointService);
  private router = inject(Router);
  private injector = inject(Injector);
  private errorRedirectEffect?: EffectRef;

  // Hot path (clicked trash on summary): selection.target() is populated
  // by AppApplicationActionsService.redirectToDelete() before navigation
  // and the wizard renders synchronously from this seed.
  // Cold path (refresh / direct URL / bookmark): selection.target() is
  // null. The computed signals below fall back to the data service's
  // signals (and the endpoint observable) — those populate as the
  // parent's data service finishes its fetch. Cold-load is uncommon but
  // still needs to render real names, not "?".
  private readonly seed = this.selection.target();

  public readonly appName = computed(() =>
    this.seed?.appName || this.dataService.app()?.entity?.name || ''
  );
  public readonly orgName = computed(() =>
    this.seed?.orgName || this.dataService.org()?.name || ''
  );
  public readonly spaceName = computed(() =>
    this.seed?.spaceName || this.dataService.space()?.name || ''
  );
  public readonly endpointName = computed(() =>
    this.seed?.endpointName || this.cfEndpointService.endpoint()?.entity?.name || ''
  );

  // Signal-native route + service binding state. Populated by direct HTTP
  // fetches to the native /pp/v1/cf/apps/{cnsi}/{app}/{routes|service_bindings}
  // endpoints in the constructor.
  public readonly routes = relatedList<StRoute>(() =>
    this.apps.fetchAppRoutes(this.applicationService.cfGuid, this.applicationService.appGuid));
  public readonly bindings = relatedList<StServiceCredentialBinding>(() =>
    this.apps.fetchAppServiceBindings(this.applicationService.cfGuid, this.applicationService.appGuid));
  // What the delete may leave behind, because it could not be loaded.
  public readonly leftBehind = computed(() => [
    this.routes.state() === 'loaded' ? '' : 'routes',
    this.bindings.state() === 'loaded' ? '' : 'service bindings',
  ].filter(Boolean).join(' and '));
  // The wizard is created only once both lists are in. Created earlier, it
  // starts on Confirm (the one step shown while they load) and stays there
  // when the Routes and Service Instances steps appear in front of it.
  public relatedLoaded = computed(() => this.routes.settled() && this.bindings.settled());

  public selectedRoutes: StRoute[] = [];
  public selectedServiceBindings: StServiceCredentialBinding[] = [];
  // fetchingApplicationData drives the top-level loading spinner. Resolves
  // once the app's own fetch and the routes + bindings fetches, which run in
  // parallel, have all completed.
  public fetchingApplicationData!: Signal<boolean>;

  public cancelUrl: string;

  // The wizard now collects selections only; it does not execute the
  // delete itself. Confirm step's submit stashes selections in
  // AppDeleteSelectionService and navigates back to the app detail page
  // we came from. The detail page (ApplicationBaseComponent) detects the
  // pending request, asks the user "Are you sure?", and runs the
  // orchestrated cleanup + delete via AppApplicationActionsService so the
  // whole sequence renders as one DELETING lifecycle event.
  routesStepHandle: SignalStepHandle = { valid: signal(true).asReadonly() };
  bindingsStepHandle: SignalStepHandle = { valid: signal(true).asReadonly() };
  confirmStepHandle: SignalStepHandle = {
    valid: signal(true).asReadonly(),
    finishButtonText: signal('Confirm').asReadonly(),
    submit: async () => {
      const { cfGuid, appGuid } = this.applicationService;
      // Read names from the computed signals at submit time — covers both
      // hot path (seed wins) and cold path (data-service-resolved names).
      this.selection.setPending(
        appGuid,
        {
          appName: this.appName(),
          endpointName: this.endpointName(),
          orgName: this.orgName(),
          spaceName: this.spaceName(),
        },
        this.selectedRoutes ?? [],
        this.selectedServiceBindings ?? [],
      );
      // Preserve ?returnUrl so the detail page's orchestrated delete can send
      // the user back to the CF-scoped wall they came from (see
      // AppApplicationActionsService.deleteWithCleanup).
      this.router.navigate(['/applications', cfGuid, appGuid], { queryParamsHandling: 'preserve' });
    },
  };

  constructor() {
    const applicationService = this.applicationService;

    this.cancelUrl = `/applications/${applicationService.cfGuid}/${applicationService.appGuid}`;

    // Top-level spinner gates on the parent data service's app load and on
    // the routes/bindings fetches below.
    this.fetchingApplicationData = computed(() => this.dataService.loading().app || !this.relatedLoaded());

    // Redirect to the app wall if the app fetch errors out — covers
    // direct-URL navigation to a deleted/non-existent app.
    runInInjectionContext(this.injector, () => {
      this.errorRedirectEffect = effect(() => {
        if (this.dataService.errors().app) {
          this.router.navigate(['/applications']);
        }
      });
    });

    // Kick a fresh app fetch so the wizard renders against current state
    // even on direct-URL load (the parent data service may already have it
    // cached from a prior visit).
    void this.dataService.refresh('app');

    // A list that cannot be loaded keeps its step, which says so and offers to
    // try again; the user can still go on and delete the app.
    void this.routes.load();
    void this.bindings.load();
  }

  // The Retry button goes away when the list arrives, so the focus moves to
  // the list's heading.
  public async retry(list: Pick<RelatedList<unknown>, 'state' | 'load'>, heading: HTMLElement) {
    if (list.state() === 'loading') {
      return;
    }
    await list.load();
    if (list.state() === 'loaded') {
      heading.focus();
    }
  }

  ngOnDestroy() {
    this.errorRedirectEffect?.destroy();
  }

  public setSelectedServiceBindings(selected: StServiceCredentialBinding[]) {
    this.selectedServiceBindings = selected;
  }

  public setSelectedRoutes(selected: StRoute[]) {
    this.selectedRoutes = selected;
  }
}
