import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  OnDestroy,
  OnInit,
  Signal,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { BaseChartDirective } from 'ng2-charts';

import { of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import {
  TailwindSnackBarService,
  TailwindSnackBarRef,
  StratosTab,
  StratosTabType,
  CurrentUserPermissionsService,
  ConfirmationDialogConfig,
  ConfirmationDialogService,
  CustomIconComponent,
  ListSubNavAction,
  ListSubNavAddAction,
  ListSubNavComponent,
  MetadataItemComponent,
  NoContentMessageComponent,
  PollingIndicatorComponent,
  ScrollFadeComponent,
} from '@stratosui/core';
import {
  ApplicationService,
  getGuids,
  CfCurrentUserPermissions,
  CardAppUsageComponent,
  StApp,
} from '@stratosui/cloud-foundry';
import { EndpointsDataService, getFullEndpointApiUrl, observeSignal } from '@stratosui/store';
import { isAutoscalerEnabled } from '../../core/autoscaler-helpers/autoscaler-available';
import { buildMetricData } from '../../core/autoscaler-helpers/autoscaler-transform-metric';
import { AutoscalerConstants } from '../../core/autoscaler-helpers/autoscaler-util';
import { AutoscalerInfoDataService } from '../../services/domain-data/autoscaler-info-data.service';
import { AutoscalerMetricDataService, AutoscalerMetricQueryParams } from '../../services/domain-data/autoscaler-metric-data.service';
import { AutoscalerPolicyDataService } from '../../services/domain-data/autoscaler-policy-data.service';
import { AutoscalerScalingHistoryDataService } from '../../services/domain-data/autoscaler-scaling-history-data.service';
import { AutoscalerTarget, AutoscalerTargetDataService } from '../../services/domain-data/autoscaler-target-data.service';
import {
  AppAutoscaleMetricChart,
  AppAutoscalerEvent,
  AppAutoscalerMetricDataLocal,
  AppAutoscalerPolicyLocal,
  AppScalingTrigger } from '../../store/app-autoscaler.types';
import { CardAutoscalerDefaultComponent } from '../../shared/card-autoscaler-default/card-autoscaler-default.component';
import { CardAutoscalerReadingsComponent } from '../../shared/card-autoscaler-readings/card-autoscaler-readings.component';

// Re-typed pagination param shape kept locally so the template / handlers
// don't have to import the legacy AutoscalerPaginationParams from the
// actions module (those actions are being deleted in the same slice).
interface AutoscalerTabPaginationParams {
  'start-time': string;
  'end-time': string;
  page: string;
  'results-per-page': string;
  'order-direction': 'asc' | 'desc';
}

@StratosTab({
  type: StratosTabType.Application,
  label: 'Autoscale',
  link: 'autoscale',
  icon: 'meter',
  iconFont: 'stratos-icons',
  hidden: (
    activatedRoute: ActivatedRoute,
    cups: CurrentUserPermissionsService,
    http: HttpClient,
  ) => {
    const endpointGuid = getGuids('cf')(activatedRoute) || window.location.pathname.split('/')[2];
    const appGuid = getGuids()(activatedRoute) || window.location.pathname.split('/')[3];
    // The side-nav calls this in its injection context; the permission
    // signal is watched for as long as the tab gate is.
    const injector = inject(Injector);

    // Native app detail returns StApp with spaceGuid + orgGuid stitched
    // server-side (composeStAppWithSpaceOrg). Replaces the legacy
    // cfEntityCatalog.application.store.getEntityService + includeRelations
    // app→space→org chain.
    const canEditApp$ = http.get<StApp>(`/pp/v1/cf/apps/${endpointGuid}/${appGuid}`).pipe(
      switchMap(app => {
        const orgGuid = app?.orgGuid;
        const spaceGuid = app?.spaceGuid;
        if (!orgGuid || !spaceGuid) {
          return of(false);
        }
        return observeSignal(cups.can(
          CfCurrentUserPermissions.APPLICATION_EDIT,
          endpointGuid,
          orgGuid,
          spaceGuid
        ), injector);
      }),
      catchError(() => of(false)),
    );

    // The app's own autoscaler: a registered one need not be at the
    // Cloud Foundry's default address.
    const autoscalerEnabled = isAutoscalerEnabled(endpointGuid, appGuid);

    return canEditApp$.pipe(
      switchMap(canEditSpace => canEditSpace ? autoscalerEnabled : of(false)),
      map(can => !can)
    );
  }
})
@Component({
  selector: 'app-autoscaler-tab-extension',
  templateUrl: './autoscaler-tab-extension.component.html',
  standalone: true,
  imports: [
    CommonModule,
    BaseChartDirective,
    ListSubNavComponent,
    CardAutoscalerDefaultComponent,
    CardAutoscalerReadingsComponent,
    CardAppUsageComponent,
    CustomIconComponent,
    MetadataItemComponent,
    PollingIndicatorComponent,
    NoContentMessageComponent,
    ScrollFadeComponent,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AutoscalerTabExtensionComponent implements OnInit, OnDestroy {
  private applicationService = inject(ApplicationService);
  private appAutoscalerPolicySnackBar = inject(TailwindSnackBarService);
  private appAutoscalerScalingHistorySnackBar = inject(TailwindSnackBarService);
  private confirmDialog = inject(ConfirmationDialogService);
  private autoscalerInfoData = inject(AutoscalerInfoDataService);
  private policyData = inject(AutoscalerPolicyDataService);
  private metricData = inject(AutoscalerMetricDataService);
  private scalingHistoryData = inject(AutoscalerScalingHistoryDataService);
  private targetData = inject(AutoscalerTargetDataService);
  private endpointsData = inject(EndpointsDataService);
  private router = inject(Router);
  private injector = inject(Injector);


  scalingRuleColumns: string[] = ['metric', 'condition', 'action'];
  specificDateColumns: string[] = ['from', 'to', 'init', 'min', 'max'];
  recurringScheduleColumns: string[] = ['effect', 'repeat', 'from', 'to', 'init', 'min', 'max'];
  scalingHistoryColumns: string[] = ['event', 'trigger', 'date', 'error'];
  metricTypes: string[] = AutoscalerConstants.MetricTypes;

  // FWT-959 Track A wave-3 (A-effects-cleanup):
  // - Policy fetch + detach now flow through AutoscalerPolicyDataService;
  //   the legacy GetAppAutoscalerPolicyAction / DetachAppAutoscalerPolicyAction
  //   dispatches and the `selectDeletionInfo` chain are gone.
  // - Metric history reads now flow through AutoscalerMetricDataService;
  //   the legacy GetAppAutoscalerAppMetricAction dispatch is gone.
  // The template binds the data-service signals directly; the policy loads
  // after the first render, so everything derived from it is computed.
  appAutoscalerPolicy!: Signal<AppAutoscalerPolicyLocal | null>;
  appAutoscalerScalingHistory!: Signal<AppAutoscalerEvent[]>;
  scalingHistoryLoading!: Signal<boolean>;

  readonly appAutoscalerAppMetricNames = computed<AppAutoscaleMetricChart[]>(() => {
    const entity = this.appAutoscalerPolicy();
    // Null safety: ensure entity and scaling_rules_map exist
    if (!entity?.scaling_rules_map) {
      return [];
    }
    return Object.keys(entity.scaling_rules_map).map((name) => {
      const unit = entity.scaling_rules_map[name]?.upper?.[0]?.unit
        || entity.scaling_rules_map[name]?.lower?.[0]?.unit;
      return {
        name,
        unit };
    });
  });

  // Which autoscaler the tab talks to; null until the server says.
  autoscalerTarget: Signal<AutoscalerTarget | null> = signal(null);
  // The address the server guesses when no autoscaler is registered for
  // the app: the Cloud Foundry's, with api. replaced by autoscaler.
  readonly guessedUrl = computed(() => {
    const cf = this.endpointsData.endpoints().get(this.applicationService.cfGuid);
    if (!cf) {
      return '';
    }
    const url = new URL(getFullEndpointApiUrl(cf));
    url.hostname = url.hostname.startsWith('api.') ? `autoscaler.${url.hostname.slice(4)}` : `autoscaler.${url.hostname}`;
    return url.origin;
  });
  readonly registeredNames = computed(() =>
    (this.autoscalerTarget()?.duplicates.registered ?? []).map(e => e.name).join(', '));
  readonly boundNames = computed(() => (this.autoscalerTarget()?.duplicates.bound ?? []).join(', '));

  // True once the policy lookup has found none (or it was detached); false
  // while it loads, so the notice does not flash before the policy lands.
  noPolicy!: Signal<boolean>;
  // Why the policy could not be read, e.g. the app is not bound to the
  // autoscaler service; shown in place of the no-policy notice
  policyError!: Signal<string | null>;

  public readonly showAutoscalerHistory = computed(() => {
    const history = this.appAutoscalerScalingHistory();
    return !!this.appAutoscalerPolicy() || (!!history && history.length > 0);
  });
  public readonly showNoPolicyMessage = computed(() => {
    const history = this.appAutoscalerScalingHistory();
    return this.noPolicy() && (!history || history.length === 0);
  });

  // The sub-nav row the other app tabs use (Routes, Variables): the rule
  // count on the left, the policy actions on the right.
  readonly scalingRuleCount = computed(() => this.appAutoscalerPolicy()?.scaling_rules_form?.length ?? 0);
  readonly policyPending = computed(() => !this.appAutoscalerPolicy() && !this.noPolicy() && !this.policyError());
  private readonly hasPolicy = computed(() => !!this.appAutoscalerPolicy());
  readonly policyActions: ListSubNavAction[] = [
    { label: 'Edit Policy', icon: 'edit', invoke: () => this.updatePolicyPage(), visible: this.hasPolicy },
    { label: 'Delete Policy', icon: 'delete', variant: 'destructive', invoke: () => this.disableAutoscaler(), visible: this.hasPolicy },
  ];
  readonly createPolicyAction: ListSubNavAddAction = {
    label: 'Create Policy',
    invoke: () => this.updatePolicyPage(true),
    visible: computed(() => this.noPolicy()),
  };

  public noPolicyMessageFirstLine = 'This application has no Autoscaler Policy';
  public noPolicyMessageSecondLine = {
    text: 'To create a policy click Create Policy above'
  };

  private appAutoscalerPolicySnackBarRef!: TailwindSnackBarRef<any>;
  private appAutoscalerScalingHistorySnackBarRef!: TailwindSnackBarRef<any>;

  // Signal: written after the first render; an OnPush view under zoneless CD only repaints for signal writes.
  readonly appAutoscalerAppMetrics = signal<Record<string, Signal<{ entity: AppAutoscalerMetricDataLocal }[]>>>({});

  paramsMetrics: AutoscalerTabPaginationParams = {
    'start-time': ((new Date()).getTime() - 60000).toString() + '000000',
    'end-time': (new Date()).getTime().toString() + '000000',
    page: '1',
    'results-per-page': '1',
    'order-direction': 'desc'
  };
  paramsHistory: AutoscalerTabPaginationParams = {
    'start-time': '0',
    'end-time': (new Date()).getTime().toString() + '000000',
    page: '1',
    'results-per-page': '5',
    'order-direction': 'desc'
  };

  ngOnDestroy(): void {
    if (this.appAutoscalerPolicySnackBarRef) {
      this.appAutoscalerPolicySnackBarRef.dismiss();
    }
    if (this.appAutoscalerScalingHistorySnackBarRef) {
      this.appAutoscalerScalingHistorySnackBarRef.dismiss();
    }
  }

  ngOnInit() {

    // Trigger autoscaler info fetch via the signal-native data service
    // (replaces the legacy fetchAutoscalerInfo helper + Store/Effects
    // path).
    const cfGuid = this.applicationService.cfGuid;
    const appGuid = this.applicationService.appGuid;
    this.autoscalerInfoData.load(cfGuid, appGuid);
    this.autoscalerTarget = this.targetData.target(cfGuid, appGuid);
    void this.targetData.load(cfGuid, appGuid);

    // Policy state from the signal-native data service, fetched below. The
    // policy signal holds null while loading (or with no policy) and the
    // policy local form once loaded.
    this.appAutoscalerPolicy = this.policyData.policy(cfGuid, appGuid);
    this.noPolicy = this.policyData.noPolicy(cfGuid, appGuid);
    this.policyError = this.policyData.error(cfGuid, appGuid);

    // The gauges follow the policy: it lands after the first render on a
    // first visit, and changes when the policy is edited or detached.
    effect(() => {
      const policy = this.appAutoscalerPolicy();
      untracked(() => this.loadLatestMetrics(policy));
    }, { injector: this.injector });

    // Signal-native history wiring. fetchScalingHistory() refreshes
    // paramsHistory.end-time and triggers load(); the data service caches
    // results per (cnsi, app).
    this.appAutoscalerScalingHistory = this.scalingHistoryData.events(cfGuid, appGuid);
    this.scalingHistoryLoading = this.scalingHistoryData.loading(cfGuid, appGuid);
    // The autoscaler refuses the events for the same reasons as the policy
    void this.policyData.load(cfGuid, appGuid).then(() => {
      if (!this.policyError()) {
        this.fetchScalingHistory();
      }
    });
    this.initErrorSub();
  }

  getAppMetric(metricName: string, trigger: AppScalingTrigger, params: AutoscalerTabPaginationParams): Signal<{ entity: AppAutoscalerMetricDataLocal }[]> {
    const cfGuid = this.applicationService.cfGuid;
    const appGuid = this.applicationService.appGuid;
    const queryParams: AutoscalerMetricQueryParams = {
      'start-time': params['start-time'],
      'end-time': params['end-time'],
      page: params.page,
      'results-per-page': params['results-per-page'],
      'order-direction': params['order-direction'],
    };

    // Trigger the fetch (fire-and-forget); the metric data service caches
    // the raw resources and we transform them into the chartable local
    // form via buildMetricData here on the consumer side. This mirrors
    // the legacy effect-side `addMetric` / buildMetricData call without
    // routing through ngrx.
    void this.metricData.load(cfGuid, appGuid, metricName, queryParams);

    const rawSig = this.metricData.metrics(cfGuid, appGuid, metricName);
    return computed<{ entity: AppAutoscalerMetricDataLocal }[]>(() => {
      const resources = rawSig();
      if (!resources || resources.length === 0) {
        // Match the legacy "no metric data" emission so the template's
        // `@if (appAutoscalerAppMetrics[metric.name] | async; as metricData)`
        // branch stays inert until at least one sample lands.
        return [];
      }
      const local = buildMetricData(
        metricName,
        { resources, total_results: resources.length, total_pages: 1 } as any,
        parseInt(params['start-time'], 10),
        parseInt(params['end-time'], 10),
        true, // skipFormat — same flag the legacy dispatch passed
        trigger,
      );
      return [{ entity: local }];
    });
  }

  loadLatestMetricsUponPolicy() {
    this.loadLatestMetrics(this.appAutoscalerPolicy());
  }

  private loadLatestMetrics(appAutoscalerPolicy: AppAutoscalerPolicyLocal | null) {
    // Null safety: ensure policy exists before processing
    if (!appAutoscalerPolicy) {
      return;
    }
    this.paramsMetrics['start-time'] = ((new Date()).getTime() - 60000).toString() + '000000';
    this.paramsMetrics['end-time'] = (new Date()).getTime().toString() + '000000';
    if (appAutoscalerPolicy.scaling_rules_map) {
      this.appAutoscalerAppMetrics.set(Object.keys(appAutoscalerPolicy.scaling_rules_map).reduce((metricMap: Record<string, Signal<{ entity: AppAutoscalerMetricDataLocal }[]>>, metricName: string) => {
        metricMap[metricName] = this.getAppMetric(metricName, appAutoscalerPolicy.scaling_rules_map[metricName], this.paramsMetrics);
        return metricMap;
      }, {}));
    }
  }

  initErrorSub() {
    const cfGuid = this.applicationService.cfGuid;
    const appGuid = this.applicationService.appGuid;

    // Signal-native scaling-history error surfacing. Effect re-runs whenever
    // the data-service error signal changes; mirrors the legacy
    // distinctUntilChanged + isAutoscalerUnavailable filter.
    let lastHistoryError: string | null = null;
    effect(() => {
      const errorMessage = this.scalingHistoryData
        .error(cfGuid, appGuid)();
      if (!errorMessage || errorMessage === lastHistoryError) {
        return;
      }
      const isAutoscalerUnavailable = errorMessage.includes('Autoscaler not available') ||
                                      errorMessage.includes('Autoscaler plugin not available');
      if (isAutoscalerUnavailable) {
        lastHistoryError = errorMessage;
        return;
      }
      lastHistoryError = errorMessage;
      if (this.appAutoscalerScalingHistorySnackBarRef) {
        this.appAutoscalerScalingHistorySnackBarRef.dismiss();
      }
      this.appAutoscalerScalingHistorySnackBarRef =
        this.appAutoscalerScalingHistorySnackBar.open(errorMessage, 'Dismiss');
    }, { injector: this.injector });
  }

  disableAutoscaler() {
    const confirmation = new ConfirmationDialogConfig(
      'Delete Policy',
      'Are you sure you want to delete the policy?',
      'Delete',
      true
    );
    this.confirmDialog.open(confirmation, () => {
      const cfGuid = this.applicationService.cfGuid;
      const appGuid = this.applicationService.appGuid;
      // Wave-3 (A-effects-cleanup): replaces the dispatch + selectDeletionInfo
      // pairwise watcher with a direct await on the data service's detach
      // promise. Failure surfacing matches the legacy snackbar UX —
      // deletionError() carries the same message extractAutoscalerError()
      // would have produced.
      this.policyData.detach(cfGuid, appGuid).catch(() => {
        // Success path: data service has cleared the cached policy +
        // flipped noPolicy(); the template re-renders via the policy
        // signal bridge automatically. Failure path: surface the
        // deletion error message in the same snackbar style as the
        // legacy ActionState.message.
        const message = this.policyData.deletionError(cfGuid, appGuid)() ?? 'unknown error';
        this.appAutoscalerPolicySnackBarRef =
          this.appAutoscalerPolicySnackBar.open(`Failed to detach policy: ${message}`, 'Dismiss');
      });
    });
  }

  updatePolicyPage = (isCreate = false) => {
    const queryParams = isCreate ? { create: isCreate } : {};
    void this.router.navigate(
      [
        'autoscaler',
        this.applicationService.cfGuid,
        this.applicationService.appGuid,
        'edit-autoscaler-policy',
      ],
      { queryParams },
    );
  };

  metricChartPage() {
    void this.router.navigate([
      'autoscaler',
      this.applicationService.cfGuid,
      this.applicationService.appGuid,
      'app-autoscaler-metric-page',
    ]);
  }

  scaleHistoryPage() {
    void this.router.navigate([
      'autoscaler',
      this.applicationService.cfGuid,
      this.applicationService.appGuid,
      'app-autoscaler-scale-history-page',
    ]);
  }

  fetchScalingHistory() {
    this.paramsHistory['end-time'] = (new Date()).getTime().toString() + '000000';
    // Fire-and-forget; errors surface via the data-service error signal.
    void this.scalingHistoryData.load(
      this.applicationService.cfGuid,
      this.applicationService.appGuid,
      { ...this.paramsHistory },
    ).catch(() => undefined);
  }

  getMetricUnit(metricType: string, unit?: string) {
    return AutoscalerConstants.getMetricUnit(metricType, unit);
  }

  public gaugeOptions = {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '70%',
    plugins: {
      legend: {
        display: false
      }
    }
  };

  // The gauge's name says what it draws: "memoryused: 30 MB of 100 MB"
  // (WCAG 1.1.1). Same data path as getGaugeData.
  gaugeLabel(metric: AppAutoscaleMetricChart, metricData: any): string {
    const entity = metricData?.[0]?.entity;
    const value = entity?.latest?.target?.[0]?.value;
    if (value === undefined || entity.chartMaxValue === undefined) {
      return `${metric.name}: no value yet`;
    }
    const unit = this.getMetricUnit(metric.name, metric.unit);
    const withUnit = (n: unknown) => unit === '%' ? `${n}%` : `${n} ${unit}`.trim();
    return `${metric.name}: ${withUnit(Number(value))} of ${withUnit(entity.chartMaxValue)}`;
  }

  getGaugeData(metricData: any) {
    if (!metricData || !metricData[0]) {
      return { labels: [], datasets: [] };
    }

    // Null safety: ensure all nested properties exist
    const entity = metricData[0]?.entity;
    if (!entity?.latest?.target?.[0] || entity.chartMaxValue === undefined) {
      return { labels: [], datasets: [] };
    }

    // target and colorTarget hold data points ({name, value}); the gauge
    // needs the value and the colour string.
    const current = Number(entity.latest.target[0].value);
    const max = entity.chartMaxValue;
    const remaining = max - current;

    const cssVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const color = entity.latest.colorTarget?.[0]?.value;

    return {
      labels: ['Current', 'Remaining'],
      datasets: [{
        data: [current, remaining],
        backgroundColor: [
          typeof color === 'string' ? color : cssVar('--color-info'),
          cssVar('--content-border')
        ]
      }]
    };
  }

}
