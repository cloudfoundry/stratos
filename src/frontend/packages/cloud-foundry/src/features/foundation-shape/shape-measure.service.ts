import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { HttpHeaders } from '@angular/common/http';
import { concat, defer, EMPTY, forkJoin, Observable, of } from 'rxjs';
import { catchError, concatMap, expand, map, reduce, switchMap, toArray } from 'rxjs/operators';

import { drainCfPages } from '../../services/endpoint-data/drain-pages';
import { CfInfoDataRegistry } from '../../services/endpoint-data/cf-info-data.registry';
import { classifyUsers, UserKinds } from './shape-users';
import { RouteSummary, summarizeRoutes } from './shape-routes';
import {
  MeasuredTimingRow,
  MeasuredTimings,
  medianOf,
  serverMsFor,
  summarizeSamples,
  TIMING_PAGE_SIZE,
  TIMING_RESOURCES,
  TIMING_SAMPLES,
  TimedSample,
} from './shape-timings';
import { CfUsersPagedDataService } from '../../shared/data-services/cf-users-paged-data.service';
import {
  StAppLifecycle,
  StAppLifecycleResponse,
  StBuildpacksResponse,
  StDomain,
  StOrgQuota,
  StRoutesResponse,
  StServiceCredentialBinding,
  StSpaceQuota,
  StStacksResponse,
  StUser,
} from '../../services/endpoint-data/stratos-types';

/**
 * Measure-on-demand blocks for the foundation shape page (GH #5702): the
 * dimensions the session registry never caches, fetched only on an explicit
 * click whose cost is stated up front. Results are keyed by endpoint and kept
 * for the session (root-provided) so a measurement survives navigation and
 * joins the shape with its own timestamp.
 */

/**
 * Ecosystem totals absent from the session registry; key = schema_version 1
 * totals name. `query` is appended to the counts probe. The session holds one
 * combined service instance count, so the managed / user-provided split is
 * probed here by the instances list's own `type` filter.
 */
export const TOTALS_PROBES: { key: string; label: string; path: string; query?: string }[] = [
  { key: 'buildpacks', label: 'Buildpacks', path: 'buildpacks' },
  { key: 'stacks', label: 'Stacks', path: 'stacks' },
  { key: 'domains', label: 'Domains', path: 'domains' },
  { key: 'organization_quotas', label: 'Org quotas', path: 'organization_quotas' },
  { key: 'space_quotas', label: 'Space quotas', path: 'space_quotas' },
  { key: 'security_groups', label: 'Security groups', path: 'security_groups' },
  { key: 'users', label: 'Users', path: 'users' },
  { key: 'isolation_segments', label: 'Isolation segments', path: 'isolation_segments' },
  { key: 'service_credential_bindings', label: 'Credential bindings', path: 'service_credential_bindings' },
  { key: 'service_instances_managed', label: 'Managed instances', path: 'service_instances', query: 'type=managed' },
  {
    key: 'service_instances_user_provided',
    label: 'User-provided instances',
    path: 'service_instances',
    query: 'type=user-provided',
  },
];

/** Sequential timed round trips behind the latency figure. */
export const ENVIRONMENT_LATENCY_SAMPLES = 5;

export interface MeasuredTotals {
  /** Probe key → count; null = that probe failed. */
  counts: Record<string, number | null>;
  fetchedAt: Date;
}

export interface MeasuredEcosystem {
  stacksDefined: string[];
  /** The stack the foundation marks as default; absent when none is flagged. */
  defaultStack?: string;
  /** Duplicate names are real (same buildpack pinned to multiple stacks). */
  buildpacksDefined: string[];
  fetchedAt: Date;
}

/**
 * Users with their org and space role grants — each `/pp/v1/cf/users/{cnsi}`
 * page carries the whole join for its users, drained across every page (the
 * endpoint is server-paged at 500; a bare GET keeps only the V3-default
 * first 50 and silently drops every later user — the same truncation #5805
 * fixed for the summary tiles). It feeds the detail export's per-org and
 * per-space `roles`; the anonymous export never carries it.
 */
export interface MeasuredRoles {
  users: StUser[];
  fetchedAt: Date;
}

/**
 * App bindings (type=app) tallied per app and per service instance — only the
 * ones that have at least one; the export pads the zeros from the population
 * counts. Key bindings are not drained: they belong to an instance, not an app.
 */
export interface MeasuredBindings {
  /** App bindings seen across all pages. */
  total: number;
  perApp: number[];
  perInstance: number[];
  fetchedAt: Date;
}

/**
 * What the browser can learn about the foundation's surroundings. Whether CAPI
 * is co-located with the console or remote cannot be determined from here, so
 * there is no field for it: the round-trip latency stands in for it.
 */
export interface MeasuredEnvironment {
  cfApiVersion?: string;
  latency?: { medianMs: number; samples: number };
  fetchedAt: Date;
}

/** Route and domain composition: see shape-routes.ts for what it holds. */
export interface MeasuredRoutes extends RouteSummary {
  fetchedAt: Date;
}

/**
 * Every app's lifecycle, joined server-side with its current droplet (what
 * it was staged with). See `/pp/v1/cf/app_lifecycle`.
 */
export interface MeasuredLifecycle {
  apps: StAppLifecycle[];
  fetchedAt: Date;
}

/**
 * Org and space quota definitions. What each org and space is assigned, and
 * how much each org uses, is worked out from the session's own drains.
 */
export interface MeasuredQuotas {
  orgQuotas: StOrgQuota[];
  spaceQuotas: StSpaceQuota[];
  fetchedAt: Date;
}

/**
 * Users counted by kind, from the same drain as the roles. Only the counts
 * are kept: the classification reads the CF API alone (see shape-users.ts).
 */
export interface MeasuredUserKinds {
  kinds: UserKinds;
  total: number;
  fetchedAt: Date;
}

const BINDINGS_PAGE_SIZE = 500;
const DOMAINS_PAGE_SIZE = 500;
/** The console server's default page size for the lifecycle drain (STRATOS_CF_PER_PAGE overrides it). */
const LIFECYCLE_PAGE_SIZE = 500;

@Injectable({ providedIn: 'root' })
export class ShapeMeasureService {
  private readonly http = inject(HttpClient);
  private readonly users = inject(CfUsersPagedDataService);
  private readonly cfInfo = inject(CfInfoDataRegistry);

  private readonly _totals = signal<ReadonlyMap<string, MeasuredTotals>>(new Map());
  private readonly _ecosystem = signal<ReadonlyMap<string, MeasuredEcosystem>>(new Map());
  private readonly _roles = signal<ReadonlyMap<string, MeasuredRoles>>(new Map());
  private readonly _bindings = signal<ReadonlyMap<string, MeasuredBindings>>(new Map());
  private readonly _routes = signal<ReadonlyMap<string, MeasuredRoutes>>(new Map());
  private readonly _lifecycle = signal<ReadonlyMap<string, MeasuredLifecycle>>(new Map());
  private readonly _quotas = signal<ReadonlyMap<string, MeasuredQuotas>>(new Map());
  private readonly _userKinds = signal<ReadonlyMap<string, MeasuredUserKinds>>(new Map());
  private readonly _environment = signal<ReadonlyMap<string, MeasuredEnvironment>>(new Map());
  private readonly _timings = signal<ReadonlyMap<string, MeasuredTimings>>(new Map());
  private readonly _operations = signal<ReadonlyMap<string, Record<string, number>>>(new Map());
  private readonly started = new Map<string, number>();
  private readonly _inFlight = signal<ReadonlySet<string>>(new Set());

  readonly totals = this._totals.asReadonly();
  readonly ecosystem = this._ecosystem.asReadonly();
  readonly roles = this._roles.asReadonly();
  readonly bindings = this._bindings.asReadonly();
  readonly routes = this._routes.asReadonly();
  readonly lifecycle = this._lifecycle.asReadonly();
  readonly quotas = this._quotas.asReadonly();
  readonly userKinds = this._userKinds.asReadonly();
  readonly environment = this._environment.asReadonly();
  readonly timings = this._timings.asReadonly();
  /** Guid → operation → ms of its latest completed run; filled by every measurement here, with no request of its own. */
  readonly operations = this._operations.asReadonly();
  readonly inFlight = this._inFlight.asReadonly();

  totalsCost(): string {
    return `${TOTALS_PROBES.length} requests`;
  }

  ecosystemCost(): string {
    return '2 requests';
  }

  bindingsCost(): string {
    return `1 request per ${BINDINGS_PAGE_SIZE} app bindings`;
  }

  routesCost(): string {
    return `1 request for routes, plus 1 per ${DOMAINS_PAGE_SIZE} domains`;
  }

  lifecycleCost(): string {
    return `2 requests per ${LIFECYCLE_PAGE_SIZE} apps (apps and their current droplets), made by the console server`;
  }

  quotasCost(): string {
    return `2 requests, plus 1 per 500 quotas; usage is computed from the apps already loaded`;
  }

  userKindsCost(): string {
    return '1 request per 500 users, from the CF API (UAA is not read)';
  }

  environmentCost(): string {
    return `up to ${ENVIRONMENT_LATENCY_SAMPLES + 1} requests (${ENVIRONMENT_LATENCY_SAMPLES} timed)`;
  }

  timingsCost(): string {
    const reads = TIMING_RESOURCES.length * 2 * TIMING_SAMPLES;
    return (
      `${reads} sequential requests (${TIMING_SAMPLES} reads of each side of ${TIMING_RESOURCES.length} resources, ` +
      `first pages of ${TIMING_PAGE_SIZE}; routes are read page by page to the end), plus 1 request for the page document`
    );
  }

  rolesCost(): string {
    return '1 request per 500 users';
  }

  measureTotals(guid: string): void {
    const key = `${guid}:totals`;
    if (!this.begin(key)) {
      return;
    }
    const probes: Record<string, ReturnType<typeof this.countProbe>> = {};
    for (const probe of TOTALS_PROBES) {
      probes[probe.key] = this.countProbe(guid, probe.path, probe.query);
    }
    forkJoin(probes).subscribe(counts => {
      this._totals.update(all => new Map(all).set(guid, { counts, fetchedAt: new Date() }));
      this.end(key);
    });
  }

  measureEcosystem(guid: string): void {
    const key = `${guid}:ecosystem`;
    if (!this.begin(key)) {
      return;
    }
    forkJoin({
      stacks: this.http.get<StStacksResponse>(`/pp/v1/cf/stacks/${guid}`).pipe(catchError(() => of(null))),
      buildpacks: this.http.get<StBuildpacksResponse>(`/pp/v1/cf/buildpacks/${guid}`).pipe(catchError(() => of(null))),
    }).subscribe(({ stacks, buildpacks }) => {
      // simplification: all-or-nothing — a partial defined-list would silently
      // skew the defined-vs-used comparison; retry is one click away.
      if (stacks && buildpacks) {
        this._ecosystem.update(all =>
          new Map(all).set(guid, {
            stacksDefined: stacks.resources.map(s => s.name),
            ...(stacks.resources.some(s => s.default) && {
              defaultStack: stacks.resources.find(s => s.default)?.name,
            }),
            buildpacksDefined: buildpacks.resources.map(b => b.name),
            fetchedAt: new Date(),
          })
        );
      }
      this.end(key, !!(stacks && buildpacks));
    });
  }

  // A fresh drain through the shared users cache, so the pages that read it
  // see the same measurement. A failure has to stay distinguishable from an
  // empty foundation (else the export says "measured, nobody has a role"),
  // so nothing is recorded on error and the retry is one click away.
  measureRoles(guid: string): void {
    const key = `${guid}:roles`;
    if (!this.begin(key)) {
      return;
    }
    this.users.refresh(guid).subscribe(() => {
      if (!this.users.errorsByCnsi()(guid)) {
        this._roles.update(all =>
          new Map(all).set(guid, { users: this.users.usersSignal(guid)(), fetchedAt: new Date() })
        );
      }
      this.end(key, !this.users.errorsByCnsi()(guid));
    });
  }

  // The same drain as the roles, so a failure records nothing here either.
  measureUserKinds(guid: string): void {
    const key = `${guid}:userKinds`;
    if (!this.begin(key)) {
      return;
    }
    this.users.refresh(guid).subscribe(() => {
      if (!this.users.errorsByCnsi()(guid)) {
        const users = this.users.usersSignal(guid)();
        this._userKinds.update(all =>
          new Map(all).set(guid, { kinds: classifyUsers(users), total: users.length, fetchedAt: new Date() })
        );
      }
      this.end(key, !this.users.errorsByCnsi()(guid));
    });
  }

  /** Drains the app bindings page by page; a failed page records nothing, so a gap never reads as "no bindings". */
  measureBindings(guid: string): void {
    const key = `${guid}:bindings`;
    if (!this.begin(key)) {
      return;
    }
    type Page = { resources: StServiceCredentialBinding[]; pagination?: { totalPages?: number } };
    const url = (page: number) =>
      `/pp/v1/cf/service_credential_bindings/${guid}?type=app&per_page=${BINDINGS_PAGE_SIZE}&page=${page}`;
    this.http
      .get<Page>(url(1))
      .pipe(
        map(first => ({ page: 1, body: first })),
        expand(({ page, body }) =>
          page < (body.pagination?.totalPages ?? 1)
            ? this.http.get<Page>(url(page + 1)).pipe(map(next => ({ page: page + 1, body: next })))
            : EMPTY
        ),
        reduce(
          (acc, { body }) => {
            for (const b of body.resources) {
              acc.total++;
              if (b.app?.guid) {
                acc.perApp.set(b.app.guid, (acc.perApp.get(b.app.guid) ?? 0) + 1);
              }
              acc.perInstance.set(b.serviceInstance.guid, (acc.perInstance.get(b.serviceInstance.guid) ?? 0) + 1);
            }
            return acc;
          },
          { total: 0, perApp: new Map<string, number>(), perInstance: new Map<string, number>() }
        ),
        catchError(() => of(null))
      )
      .subscribe(tally => {
        if (tally) {
          this._bindings.update(all =>
            new Map(all).set(guid, {
              total: tally.total,
              perApp: [...tally.perApp.values()],
              perInstance: [...tally.perInstance.values()],
              fetchedAt: new Date(),
            })
          );
        }
        this.end(key, !!tally);
      });
  }

  /**
   * Routes (the backend pages through them in one request, each carrying its
   * destinations) and every page of domains. All-or-nothing: with either side
   * missing, per-domain counts and destination tallies would be wrong.
   */
  measureRoutes(guid: string): void {
    const key = `${guid}:routes`;
    if (!this.begin(key)) {
      return;
    }
    type Page = { resources: StDomain[]; pagination?: { totalPages?: number } };
    const url = (page: number) => `/pp/v1/cf/domains/${guid}?per_page=${DOMAINS_PAGE_SIZE}&page=${page}`;
    const domains = this.http.get<Page>(url(1)).pipe(
      map(first => ({ page: 1, body: first })),
      expand(({ page, body }) =>
        page < (body.pagination?.totalPages ?? 1)
          ? this.http.get<Page>(url(page + 1)).pipe(map(next => ({ page: page + 1, body: next })))
          : EMPTY
      ),
      reduce((acc, { body }) => acc.concat(body.resources), [] as StDomain[]),
      catchError(() => of(null))
    );
    forkJoin({
      routes: this.http.get<StRoutesResponse>(`/pp/v1/cf/routes/${guid}`).pipe(catchError(() => of(null))),
      domains,
    }).subscribe(({ routes, domains: domainList }) => {
      if (routes && domainList) {
        this._routes.update(all =>
          new Map(all).set(guid, { ...summarizeRoutes(routes.resources ?? [], domainList), fetchedAt: new Date() })
        );
      }
      this.end(key, !!(routes && domainList));
    });
  }

  /**
   * One request: the console server drains the apps and their current
   * droplets and joins them. A failure records nothing, so a gap never reads
   * as "no apps use any buildpack".
   */
  measureLifecycle(guid: string): void {
    const key = `${guid}:lifecycle`;
    if (!this.begin(key)) {
      return;
    }
    this.http
      .get<StAppLifecycleResponse>(`/pp/v1/cf/app_lifecycle/${guid}`)
      .pipe(catchError(() => of(null)))
      .subscribe(body => {
        if (body) {
          this._lifecycle.update(all =>
            new Map(all).set(guid, { apps: body.resources ?? [], fetchedAt: new Date() })
          );
        }
        this.end(key, !!body);
      });
  }

  /**
   * Both quota definition lists, every page. All-or-nothing: a missing list
   * would read as "no quotas defined" and skew the defined-vs-used counts.
   */
  measureQuotas(guid: string): void {
    const key = `${guid}:quotas`;
    if (!this.begin(key)) {
      return;
    }
    forkJoin({
      orgQuotas: this.drainList<StOrgQuota>(`/pp/v1/cf/organization_quotas/${guid}`),
      spaceQuotas: this.drainList<StSpaceQuota>(`/pp/v1/cf/space_quotas/${guid}`),
    }).subscribe(({ orgQuotas, spaceQuotas }) => {
      if (orgQuotas && spaceQuotas) {
        this._quotas.update(all => new Map(all).set(guid, { orgQuotas, spaceQuotas, fetchedAt: new Date() }));
      }
      this.end(key, !!(orgQuotas && spaceQuotas));
    });
  }

  /**
   * CF API version from the shared CF info (no extra fetch when it is warm),
   * plus the median of sequential timed `?return=counts` probes through the
   * console. A failed sample drops the latency rather than skew the median.
   */
  measureEnvironment(guid: string): void {
    const key = `${guid}:environment`;
    if (!this.begin(key)) {
      return;
    }
    const info = this.cfInfo.acquire(guid);
    const timed = defer(() => {
      const started = performance.now();
      return this.http
        .get(`/pp/v1/cf/buildpacks/${guid}?return=counts`)
        .pipe(map(() => performance.now() - started));
    });
    const samples = concat(...Array.from({ length: ENVIRONMENT_LATENCY_SAMPLES }, () => timed)).pipe(
      toArray(),
      catchError(() => of<number[]>([]))
    );
    info
      .load()
      .pipe(
        catchError(() => of(undefined)),
        switchMap(() => samples)
      )
      .subscribe(times => {
        const cfApiVersion = info.info()?.api_version;
        const latency = times.length ? { medianMs: medianOf(times), samples: times.length } : undefined;
        if (cfApiVersion || latency) {
          this._environment.update(all =>
            new Map(all).set(guid, {
              ...(cfApiVersion && { cfApiVersion }),
              ...(latency && { latency }),
              fetchedAt: new Date(),
            })
          );
        }
        this.end(key, !!(cfApiVersion || latency));
      });
  }

  /**
   * The backend cost baseline: each resource read through the passthrough
   * proxy (raw CAPI) and through the native handler, the same first page of
   * TIMING_PAGE_SIZE, TIMING_SAMPLES times each, strictly one request at a time
   * and raw then native alternating so drift hits both sides. Routes have no
   * paged native read, so both sides read every page. A resource whose read
   * fails is left out; nothing else is in flight from this measurement.
   */
  measureTimings(guid: string): void {
    const key = `${guid}:timings`;
    if (!this.begin(key)) {
      return;
    }
    const resources = concat(...TIMING_RESOURCES.map(res => this.timeResource(guid, res))).pipe(toArray());
    this.readCspNonce()
      .pipe(switchMap(cspNonce => resources.pipe(map(rows => ({ cspNonce, rows })))))
      .subscribe(({ cspNonce, rows }) => {
        const found = rows.filter((r): r is { key: string; row: MeasuredTimingRow } => r !== null);
        if (found.length || cspNonce !== undefined) {
          this._timings.update(all =>
            new Map(all).set(guid, {
              samples: TIMING_SAMPLES,
              resources: Object.fromEntries(found.map(r => [r.key, r.row])),
              ...(cspNonce !== undefined && { cspNonce }),
              fetchedAt: new Date(),
            })
          );
        }
        this.end(key, found.length > 0);
      });
  }

  private timeResource(
    guid: string,
    res: (typeof TIMING_RESOURCES)[number]
  ): Observable<{ key: string; row: MeasuredTimingRow } | null> {
    const nativeBase = `/pp/v1/cf/${res.native}/${guid}`;
    const nativeUrl = res.drain
      ? nativeBase
      : `${nativeBase}?per_page=${TIMING_PAGE_SIZE}&page=1${res.query ? `&${res.query}` : ''}`;
    const round = this.timedRawRead(guid, res).pipe(
      concatMap(raw => this.timedGet(nativeUrl).pipe(map(native => ({ raw, native }))))
    );
    return concat(...Array.from({ length: TIMING_SAMPLES }, () => round)).pipe(
      toArray(),
      map(pairs => ({
        key: res.key,
        row: {
          scope: res.drain ? 'full_drain' : 'first_page',
          raw: summarizeSamples(pairs.map(p => p.raw)),
          native: summarizeSamples(pairs.map(p => p.native)),
        } as MeasuredTimingRow,
      })),
      catchError(() => of(null))
    );
  }

  /** The raw CAPI first page, or every page one after another for a drained resource. */
  private timedRawRead(guid: string, res: (typeof TIMING_RESOURCES)[number]): Observable<TimedSample> {
    type Page = { pagination?: { total_pages?: number } };
    const headers = new HttpHeaders({ 'x-cap-cnsi-list': guid, 'x-cap-passthrough': 'true' });
    const page = (n: number) =>
      this.timedGet<Page>(`/pp/v1/proxy/v3/${res.raw}?per_page=${TIMING_PAGE_SIZE}&page=${n}`, headers).pipe(
        map(sample => ({ n, sample }))
      );
    const first = page(1);
    if (!res.drain) {
      return first.pipe(map(({ sample }) => sample));
    }
    return first.pipe(
      expand(({ n, sample }) => (n < (sample.body?.pagination?.total_pages ?? 1) ? page(n + 1) : EMPTY)),
      toArray(),
      map(pages => {
        const servers = pages.map(p => p.sample.serverMs);
        return {
          ms: pages.reduce((sum, p) => sum + p.sample.ms, 0),
          ...(servers.every((s): s is number => s !== undefined) && { serverMs: servers.reduce((a, b) => a + b, 0) }),
        };
      })
    );
  }

  /** One read timed on the wall clock, with the server time from Resource Timing when the browser has an entry. */
  private timedGet<T = unknown>(url: string, headers?: HttpHeaders): Observable<TimedSample & { body: T }> {
    return defer(() => {
      const absolute = new URL(url, document.baseURI).href;
      const started = performance.now();
      return this.http.get<T>(url, { headers }).pipe(
        map(body => ({ body, ms: performance.now() - started, serverMs: serverMsFor(absolute, started) }))
      );
    });
  }

  /**
   * Whether the response that served this page carried a CSP nonce, read
   * from a fresh read of the page document's headers (the browser does not
   * expose the policy it enforces). Undefined when that read fails.
   */
  private readCspNonce(): Observable<boolean | undefined> {
    return this.http
      .get(new URL(document.baseURI).pathname, { observe: 'response', responseType: 'text' })
      .pipe(
        map(res =>
          ['Content-Security-Policy', 'Content-Security-Policy-Report-Only'].some(h =>
            (res.headers.get(h) ?? '').includes("'nonce-")
          )
        ),
        catchError(() => of(undefined))
      );
  }

  /** Every page of a list endpoint, with the shared drain's transient retry; null when it fails. */
  private drainList<T>(path: string): Observable<T[] | null> {
    return drainCfPages<T>(this.http, path).pipe(
      map(drained => drained.resources),
      catchError(() => of(null))
    );
  }

  private countProbe(guid: string, path: string, query?: string): Observable<number | null> {
    return this.http.get<{ totalResults: number }>(`/pp/v1/cf/${path}/${guid}?return=counts${query ? `&${query}` : ''}`).pipe(
      map(r => r?.totalResults ?? 0),
      catchError(() => of<number | null>(null))
    );
  }

  private begin(key: string): boolean {
    if (this._inFlight().has(key)) {
      return false;
    }
    this._inFlight.update(set => new Set(set).add(key));
    this.started.set(key, performance.now());
    return true;
  }

  /** `completed` = the run produced a result; only those leave a duration, so a failure is never reported as a time. */
  private end(key: string, completed = true): void {
    const started = this.started.get(key);
    this.started.delete(key);
    if (completed && started !== undefined) {
      const [guid, name] = key.split(':');
      const operation = name.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
      this._operations.update(all =>
        new Map(all).set(guid, { ...all.get(guid), [operation]: performance.now() - started })
      );
    }
    this._inFlight.update(set => {
      const next = new Set(set);
      next.delete(key);
      return next;
    });
  }
}
