import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, Signal, computed, effect, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { DialogErrorComponent, IHeaderBreadcrumb, ListSubNavAddAction, ListSubNavComponent, PageHeaderComponent } from '@stratosui/core';
import { unknownHow, unknownOutcomeMessage } from '../../../services/async-jobs/unknown-outcome-message';
import { writeWithJob } from '../../../services/async-jobs/write-with-job';
import {
  RawServiceKey, ServiceCatalogDataService, ServiceKeyView, SignalSource, toServiceKeyView,
} from '../../../services/endpoint-data/service-catalog-data.service';
import { StServiceInstance } from '../../../services/endpoint-data/stratos-types';
import { CfEndpointsDataService } from '../../../services/domain-data/cf-endpoints-data.service';
import { CredentialField, MaskedCredentialsComponent, toCredentialFields } from '../../../shared/components/masked-credentials/masked-credentials.component';
import { AppBusyComponent } from '@stratosui/core';
import { httpErrorResponseToSafeString, extractHttpErrorMessage, pathSegment } from '@stratosui/store';

type RowStatus = 'idle' | 'busy' | 'error';

interface KeyDetailsResponse {
  credentials?: Record<string, unknown>;
}

interface OfferingBindableResponse {
  bindable?: boolean;
}

// ServiceKeysComponent — per-instance Service Keys page, reached via the
// /services/:type/:endpointId/:serviceInstanceId/keys route (sibling to the
// edit/detach action routes). Service keys are credential bindings (type=key).
// Each key renders as an accordion panel (mirroring the app instances
// accordion); expanding lazily loads its credentials, shown as a masked,
// per-field-copyable list. Create/delete ride the writeWithJob async-job
// contract.
@Component({
  selector: 'app-service-keys',
  templateUrl: './service-keys.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppBusyComponent, DatePipe, PageHeaderComponent, ListSubNavComponent, MaskedCredentialsComponent, DialogErrorComponent],
})
export class ServiceKeysComponent {
  private http = inject(HttpClient);
  private catalog = inject(ServiceCatalogDataService);
  private endpoints = inject(CfEndpointsDataService);

  readonly cfGuid: string;
  readonly siGuid: string;

  private instanceSource: SignalSource<StServiceInstance | null>;
  readonly title: Signal<string> = computed(() => {
    const name = this.instanceSource.value()?.name;
    return name ? `Service keys for '${name}'` : 'Service keys';
  });

  // Context-aware breadcrumbs. The keys page is reached from several lists, so
  // it offers one breadcrumb set per origin and lets PageHeader pick by the
  // ?breadcrumbs= query hint the row action set (see buildServiceInstanceRowActions):
  //   - default (no key): the global /services wall.
  //   - 'cf': back to this endpoint's CF Services tab.
  //   - 'space-services': the full endpoint -> org -> space trail back to the
  //     space's Service Instances tab.
  // The CF trail is built from the instance's space/organization (populated at
  // the summary tier this page fetches) and the endpoint name from the
  // registry; the space-services set is omitted until that data has loaded, so
  // PageHeader transiently falls back to the default until it re-resolves.
  readonly breadcrumbs: Signal<IHeaderBreadcrumb[]> = computed(() => {
    const cfGuid = this.cfGuid;
    const cfBase = `/cloud-foundry/${cfGuid}`;
    const endpointName = this.endpoints.connectedCfList().find(e => e.guid === cfGuid)?.name ?? 'Services';

    const crumbs: IHeaderBreadcrumb[] = [
      { breadcrumbs: [{ value: 'Services', routerLink: '/services' }] },
      { key: 'cf', breadcrumbs: [{ value: endpointName, routerLink: `${cfBase}/services` }] },
    ];

    const space = this.instanceSource.value()?.space;
    const org = space?.organization;
    if (space?.guid && org?.guid) {
      const orgBase = `${cfBase}/organizations/${org.guid}`;
      crumbs.push({
        key: 'space-services',
        breadcrumbs: [
          { value: endpointName, routerLink: `${cfBase}/organizations` },
          { value: org.name ?? 'Organization', routerLink: `${orgBase}/spaces` },
          { value: space.name ?? 'Space', routerLink: `${orgBase}/spaces/${space.guid}/service-instances` },
        ],
      });
    }
    return crumbs;
  });

  // Reloadable list source: swapping the signal re-derives keys/loading.
  private keysSource = signal<SignalSource<ServiceKeyView[]>>(
    { value: signal<ServiceKeyView[]>([]).asReadonly(), isLoading: signal(false).asReadonly(), error: signal(null).asReadonly() },
  );
  // Keys added since the last fetch, appended from the create response so
  // the list updates without a refetch; reload() drops them once the
  // server list is re-read.
  private addedKeys = signal<ServiceKeyView[]>([]);
  readonly keys: Signal<ServiceKeyView[]> = computed(() => [...this.keysSource().value(), ...this.addedKeys()]);
  readonly loading: Signal<boolean> = computed(() => this.keysSource().isLoading());

  readonly newKeyName = signal('');
  readonly creating = signal(false);
  readonly errorMessage = signal<string | null>(null);
  // Inline create form on the sub-nav row (revealed by the Add button),
  // mirroring the Variables tab pattern rather than an always-visible form.
  readonly isAdding = signal(false);
  readonly keyCount = computed(() => this.keys().length);

  // Authoritative bindability backup. The list row-action gate is best-effort
  // off the warmed offerings store (which can be cold/slow on multi-CF
  // foundations), so it may fail open and show the action for a non-bindable
  // service. Here we fetch the offering directly once the instance loads and
  // block create when the broker doesn't support keys. undefined = not yet
  // known (fail open); false = confirmed not supported.
  readonly bindable = signal<boolean | undefined>(undefined);
  readonly notBindable = computed(() => this.bindable() === false);
  private bindableFetchStarted = false;

  // Sub-nav "Add Service Key" button → reveals the inline create form.
  // Disabled when the offering isn't bindable (no keys possible).
  readonly addKeyAction: ListSubNavAddAction = {
    label: 'Add Service Key',
    icon: 'add',
    invoke: () => { this.errorMessage.set(null); this.newKeyName.set(''); this.isAdding.set(true); },
    disabled: this.notBindable,
  };

  // Accordion + per-key credential state, all keyed by key guid.
  private openByGuid = signal<Record<string, boolean>>({});
  private credsByGuid = signal<Record<string, Record<string, unknown>>>({});
  private credsLoadingByGuid = signal<Record<string, boolean>>({});
  private credsErrorByGuid = signal<Record<string, string>>({});
  // Per-key delete status.
  private statusByGuid = signal<Record<string, RowStatus>>({});
  // Transient "Copied" feedback for the header Copy-all button, by key guid.
  readonly copiedAllGuid = signal<string | null>(null);

  isOpen = (guid: string): boolean => this.openByGuid()[guid] ?? false;
  credsLoading = (guid: string): boolean => this.credsLoadingByGuid()[guid] ?? false;
  credsError = (guid: string): string | undefined => this.credsErrorByGuid()[guid];
  rowStatus = (guid: string): RowStatus => this.statusByGuid()[guid] ?? 'idle';
  credentialFields = (guid: string): CredentialField[] => {
    const creds = this.credsByGuid()[guid];
    return creds ? toCredentialFields(creds) : [];
  };

  constructor() {
    const route = inject(ActivatedRoute);
    this.cfGuid = route.snapshot.params.endpointId;
    this.siGuid = route.snapshot.params.serviceInstanceId;
    this.instanceSource = this.catalog.serviceInstance(this.cfGuid, this.siGuid);
    this.reload();

    // Once the instance summary lands we know the offering guid; fetch the
    // offering once to resolve bindability authoritatively (backup for the
    // best-effort list gate). Runs in the injection context so the effect is
    // cleaned up with the component.
    effect(() => {
      const offeringGuid = this.instanceSource.value()?.servicePlan?.serviceOffering?.guid;
      if (this.bindableFetchStarted || !offeringGuid) return;
      this.bindableFetchStarted = true;
      void this.loadBindable(offeringGuid);
    });
  }

  reload(): void {
    this.addedKeys.set([]);
    this.keysSource.set(this.catalog.serviceKeysForInstance(this.cfGuid, this.siGuid));
  }

  /** A key whose create never completed has nothing to fetch. */
  isFailed = (guid: string): boolean => this.keys().find(k => k.guid === guid)?.lastOperationState === 'failed';

  toggleOpen(guid: string): void {
    const opening = !this.isOpen(guid);
    this.openByGuid.update(prev => ({ ...prev, [guid]: opening }));
    if (opening && !this.isFailed(guid) && this.credsByGuid()[guid] === undefined && !this.credsLoading(guid)) {
      void this.loadCredentials(guid);
    }
  }

  // Header "Copy all (JSON)" — works without expanding the panel: loads the
  // credentials on demand if they aren't cached yet, then copies. (The copy
  // component copies synchronously, so it can't drive a lazy fetch — hence
  // this async handler.)
  async copyAllCredentials(guid: string): Promise<void> {
    if (this.credsByGuid()[guid] === undefined) {
      await this.loadCredentials(guid);
    }
    const creds = this.credsByGuid()[guid];
    if (creds === undefined) {
      this.errorMessage.set(`Failed to load credentials: ${this.credsError(guid) ?? 'unknown error'}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(creds, null, 2));
      this.copiedAllGuid.set(guid);
      setTimeout(() => { if (this.copiedAllGuid() === guid) this.copiedAllGuid.set(null); }, 2000);
    } catch {
      this.errorMessage.set('Failed to copy credentials to clipboard.');
    }
  }

  private async loadCredentials(guid: string): Promise<void> {
    this.credsLoadingByGuid.update(prev => ({ ...prev, [guid]: true }));
    this.credsErrorByGuid.update(prev => { const n = { ...prev }; delete n[guid]; return n; });
    try {
      const details = await firstValueFrom(
        this.http.get<KeyDetailsResponse>(`/pp/v1/cf/service_keys/${pathSegment(this.cfGuid)}/${pathSegment(guid)}/details`),
      );
      this.credsByGuid.update(prev => ({ ...prev, [guid]: details?.credentials ?? {} }));
    } catch (err: unknown) {
      // A read, not a write: name the HTTP status with the reason.
      this.credsErrorByGuid.update(prev => ({ ...prev, [guid]: httpErrorResponseToSafeString(err) || 'unknown error' }));
    } finally {
      this.credsLoadingByGuid.update(prev => ({ ...prev, [guid]: false }));
    }
  }

  private async loadBindable(offeringGuid: string): Promise<void> {
    try {
      // ?return=summary — bindable is only populated at summary+ tier; the
      // base tier omits it (which would leave the guard fail-open).
      const offering = await firstValueFrom(
        this.http.get<OfferingBindableResponse>(`/pp/v1/cf/service_offerings/${pathSegment(this.cfGuid)}/${pathSegment(offeringGuid)}?return=summary`),
      );
      // Absent flag → treat as supported (fail open); explicit false → blocked.
      this.bindable.set(offering?.bindable ?? true);
    } catch {
      // Leave undefined (fail open) — don't block create on a lookup failure.
    }
  }

  async createKey(): Promise<void> {
    const name = this.newKeyName().trim();
    if (!name || this.creating() || this.notBindable()) {
      return;
    }
    this.creating.set(true);
    this.errorMessage.set(null);
    const body = {
      name,
      relationships: { service_instance: { data: { guid: this.siGuid } } },
    };
    try {
      const r = await writeWithJob<RawServiceKey>(
        this.http,
        this.http.post(`/pp/v1/cf/service_keys/${pathSegment(this.cfGuid)}`, body, { observe: 'response' as const }),
      );
      this.newKeyName.set('');
      this.isAdding.set(false);
      if (r.status === 'UNKNOWN') {
        // Ended, result unknown: the re-read list shows whether it exists.
        this.errorMessage.set(unknownOutcomeMessage(`Create key "${name}"`, 'The Service Keys list', unknownHow(r)));
        this.reload();
        return;
      }
      // A sync broker answers with the key itself; an async one resolves to
      // the CF job, which has no key fields, so the list is re-read instead.
      if (r.state?.type === 'key' && r.state.guid) {
        this.addedKeys.update(keys => [...keys, toServiceKeyView(r.state as RawServiceKey)]);
      } else {
        this.reload();
      }
    } catch (err: unknown) {
      this.errorMessage.set(`Failed to create key: ${extractHttpErrorMessage(err)}`);
    } finally {
      this.creating.set(false);
    }
  }

  cancelCreate(): void {
    if (this.creating()) {
      return;
    }
    this.isAdding.set(false);
    this.newKeyName.set('');
  }

  async deleteKey(guid: string): Promise<void> {
    if (this.rowStatus(guid) === 'busy') {
      return;
    }
    this.setStatus(guid, 'busy');
    const name = this.keys().find(k => k.guid === guid)?.name ?? guid;
    try {
      const r = await writeWithJob(
        this.http,
        this.http.delete(`/pp/v1/cf/service_keys/${pathSegment(this.cfGuid)}/${pathSegment(guid)}`, { observe: 'response' as const }),
      );
      if (r.status === 'UNKNOWN') {
        // Ended, result unknown: free the row; the re-read list shows
        // whether the key is still there.
        this.setStatus(guid, 'idle');
        this.errorMessage.set(unknownOutcomeMessage(`Delete key "${name}"`, 'The Service Keys list', unknownHow(r)));
      }
      this.reload();
    } catch (err: unknown) {
      this.setStatus(guid, 'error');
      this.errorMessage.set(`Failed to delete key: ${extractHttpErrorMessage(err)}`);
    }
  }

  private setStatus(guid: string, status: RowStatus): void {
    this.statusByGuid.update(prev => ({ ...prev, [guid]: status }));
  }

}
