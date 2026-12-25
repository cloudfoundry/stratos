import { HttpClient, HttpParams } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, Signal, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import {
  ConfirmationDialogConfig,
  ConfirmationDialogService,
  DialogErrorComponent,
  IHeaderBreadcrumb,
  PageHeaderComponent,
  SignalStepHandle,
  StepComponent,
  StepOnNextResult,
  SteppersComponent,
  UrlPartsPipe,
} from '@stratosui/core';
import { UnknownHow, unknownHow, unknownOutcomeMessage } from '../../../services/async-jobs/unknown-outcome-message';
import { writeWithJob } from '../../../services/async-jobs/write-with-job';
import {
  RawRouteServiceBinding,
  RouteServiceBindingView,
  ServiceCatalogDataService,
  SignalSource,
  toRouteServiceBindingView,
} from '../../../services/endpoint-data/service-catalog-data.service';
import { StServiceInstance } from '../../../services/endpoint-data/stratos-types';
import { extractHttpErrorMessage, pathSegment } from '@stratosui/store';

// RouteServiceComponent — per-route "route service" management, reached via the
// /services/route-service/:endpointId/:routeGuid route (Route Service row action
// on the cf-routes lists). A route binds to 0-or-1 service instance (a route
// service). When unbound (or rebinding) it shows a one-step stepper to pick a
// managed service instance in the route's space and bind it; when bound it shows
// the binding with Unbind / Rebind. Bind/unbind ride the writeWithJob contract.
@Component({
  selector: 'app-route-service',
  templateUrl: './route-service.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeaderComponent, SteppersComponent, StepComponent, DialogErrorComponent, UrlPartsPipe],
})
export class RouteServiceComponent {
  private http = inject(HttpClient);
  private catalog = inject(ServiceCatalogDataService);
  private router = inject(Router);
  private confirmDialog = inject(ConfirmationDialogService);

  readonly cfGuid: string;
  readonly routeGuid: string;
  readonly spaceGuid: string;
  // The route's address as Cloud Foundry reports it for routeGuid, never a
  // value taken from the page address.
  readonly routeUrl = signal('');

  readonly title: Signal<string> = computed(() =>
    this.routeUrl() ? `Route service for '${this.routeUrl()}'` : 'Route service');
  readonly breadcrumbs: IHeaderBreadcrumb[];

  // Current binding (0-or-1), reloadable by swapping the source signal.
  private bindingSource = signal<SignalSource<RouteServiceBindingView | null>>(
    { value: signal<RouteServiceBindingView | null>(null).asReadonly(), isLoading: signal(false).asReadonly(), error: signal(null).asReadonly() },
  );
  // The binding created by the last bind, taken from the create response so
  // the page updates without a refetch; reload() clears it once the server
  // binding is re-read.
  private boundNow = signal<RouteServiceBindingView | null>(null);
  readonly binding: Signal<RouteServiceBindingView | null> = computed(() => this.boundNow() ?? this.bindingSource().value());
  readonly loading: Signal<boolean> = computed(() => this.bindingSource().isLoading());

  // Managed service instances in the route's space — the bind picker, and the
  // source for resolving the bound instance's display name.
  private siSource: SignalSource<StServiceInstance[]>;
  readonly serviceInstances: Signal<StServiceInstance[]> = computed(() =>
    this.siSource.value().filter(si => si.type !== 'user-provided'));
  boundInstanceName = computed(() => {
    const guid = this.binding()?.serviceInstanceGuid;
    if (!guid) return '';
    return this.siSource.value().find(si => si.guid === guid)?.name ?? guid;
  });

  readonly selectedSiGuid = signal<string | null>(null);
  readonly rebinding = signal(false);
  readonly busy = signal(false);
  readonly errorMessage = signal<string | null>(null);

  // Show the bind stepper when there is no binding, or the user chose Rebind.
  readonly showStepper = computed(() => !this.loading() && (!this.binding() || this.rebinding()));

  readonly bindStepHandle: SignalStepHandle = {
    valid: computed(() => !!this.selectedSiGuid() && !this.busy()),
    submit: () => this.bind(),
  };

  private instanceName(siGuid: string): string {
    return this.siSource.value().find(si => si.guid === siGuid)?.name ?? siGuid;
  }

  // A write with an unknown result: say so, leave the stepper,
  // and re-read the binding so the page shows what CF holds.
  private endedUnknown(leadIn: string, how: UnknownHow): StepOnNextResult {
    const message = unknownOutcomeMessage(leadIn, 'This page', how);
    this.errorMessage.set(message);
    this.rebinding.set(false);
    this.selectedSiGuid.set(null);
    this.reload();
    return { success: false, message };
  }

  constructor() {
    const route = inject(ActivatedRoute);
    this.cfGuid = route.snapshot.params.endpointId;
    this.routeGuid = route.snapshot.params.routeGuid;
    this.spaceGuid = route.snapshot.queryParamMap.get('space') ?? '';
    this.breadcrumbs = [{ breadcrumbs: [{ value: 'Routes', routerLink: `/cloud-foundry/${this.cfGuid}/routes` }] }];
    this.siSource = this.catalog.serviceInstancesInSpace(this.cfGuid, this.spaceGuid);
    this.reload();
    this.http.get<{ resources?: { url?: string }[] }>(
      `/pp/v1/cf/routes/${this.cfGuid}`,
      { params: new HttpParams().set('guids', this.routeGuid) },
    ).subscribe({
      next: resp => this.routeUrl.set(resp?.resources?.[0]?.url ?? ''),
      error: () => this.routeUrl.set(''),
    });
  }

  reload(): void {
    this.boundNow.set(null);
    this.bindingSource.set(this.catalog.routeServiceBinding(this.cfGuid, this.routeGuid));
  }

  private routeLabel(): string {
    return this.routeUrl() ? `"${this.routeUrl()}"` : 'this route';
  }

  confirmRebind(): void {
    if (this.busy()) return;
    this.confirmDialog.open(new ConfirmationDialogConfig(
      'Rebind route service?',
      `The current route service on ${this.routeLabel()} is removed when you bind a new one.`,
      'Rebind',
      true,
    ), () => this.startRebind());
  }

  confirmUnbind(): void {
    if (this.busy()) return;
    this.confirmDialog.open(new ConfirmationDialogConfig(
      'Unbind route service?',
      `Unbind the route service from ${this.routeLabel()}?`,
      'Unbind',
      true,
    ), () => { void this.unbind(); });
  }

  startRebind(): void {
    this.selectedSiGuid.set(null);
    this.errorMessage.set(null);
    this.rebinding.set(true);
  }

  private async bind(): Promise<void | StepOnNextResult> {
    const siGuid = this.selectedSiGuid();
    if (!siGuid || this.busy()) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    // Rebind: drop the existing binding first (route-service bindings are
    // immutable except metadata, so "edit" = unbind + rebind).
    const existing = this.binding();
    let unbindDone = false;
    try {
      if (existing) {
        const unbound = await writeWithJob(
          this.http,
          this.http.delete(`/pp/v1/cf/service_route_bindings/${pathSegment(this.cfGuid)}/${pathSegment(existing.guid)}`, { observe: 'response' as const }),
        );
        if (unbound.status === 'UNKNOWN') {
          // CF allows one route service per route: binding again while the
          // old one may still be there cannot be right.
          return this.endedUnknown(`Unbind "${this.instanceName(existing.serviceInstanceGuid)}"`, unknownHow(unbound));
        }
        unbindDone = true;
      }
      const body = {
        relationships: {
          route: { data: { guid: this.routeGuid } },
          service_instance: { data: { guid: siGuid } },
        },
      };
      const r = await writeWithJob<RawRouteServiceBinding>(
        this.http,
        this.http.post(`/pp/v1/cf/service_route_bindings/${pathSegment(this.cfGuid)}`, body, { observe: 'response' as const }),
      );
      if (r.status === 'UNKNOWN') {
        return this.endedUnknown(`Bind "${this.instanceName(siGuid)}"`, unknownHow(r));
      }
      this.rebinding.set(false);
      this.selectedSiGuid.set(null);
      // A user-provided instance binds synchronously and answers with the
      // binding; a managed one resolves to the CF job, which carries no
      // binding fields, so the page re-reads instead.
      if (r.state?.guid && r.state.relationships?.service_instance?.data?.guid) {
        this.boundNow.set(toRouteServiceBindingView(r.state));
      } else {
        this.reload();
      }
    } catch (err: unknown) {
      this.errorMessage.set(`Failed to bind service: ${extractHttpErrorMessage(err)}`);
      // The old binding is already gone in CF: re-read so the page stops
      // showing it (a retry would otherwise delete it again and get a 404).
      if (unbindDone) this.reload();
      throw err;
    } finally {
      this.busy.set(false);
    }
  }

  async unbind(): Promise<void> {
    const existing = this.binding();
    if (!existing || this.busy()) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      const r = await writeWithJob(
        this.http,
        this.http.delete(`/pp/v1/cf/service_route_bindings/${pathSegment(this.cfGuid)}/${pathSegment(existing.guid)}`, { observe: 'response' as const }),
      );
      if (r.status === 'UNKNOWN') {
        this.endedUnknown(`Unbind "${this.instanceName(existing.serviceInstanceGuid)}"`, unknownHow(r));
        return;
      }
      this.reload();
    } catch (err: unknown) {
      this.errorMessage.set(`Failed to unbind service: ${extractHttpErrorMessage(err)}`);
    } finally {
      this.busy.set(false);
    }
  }

}
