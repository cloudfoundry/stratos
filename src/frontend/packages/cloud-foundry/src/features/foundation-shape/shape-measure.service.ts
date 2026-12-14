import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { concat, defer, EMPTY, forkJoin, Observable, of } from 'rxjs';
import { catchError, expand, map, reduce, switchMap, toArray } from 'rxjs/operators';

import { drainCfPages } from '../../services/endpoint-data/drain-pages';
import { CfInfoDataRegistry } from '../../services/endpoint-data/cf-info-data.registry';
import { classifyUsers, UserKinds } from './shape-users';
import { RouteSummary, summarizeRoutes } from './shape-routes';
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

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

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
      this.end(key);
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
      this.end(key);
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
      this.end(key);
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
        this.end(key);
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
      this.end(key);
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
        this.end(key);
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
      this.end(key);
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
        const latency = times.length ? { medianMs: median(times), samples: times.length } : undefined;
        if (cfApiVersion || latency) {
          this._environment.update(all =>
            new Map(all).set(guid, {
              ...(cfApiVersion && { cfApiVersion }),
              ...(latency && { latency }),
              fetchedAt: new Date(),
            })
          );
        }
        this.end(key);
      });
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
    return true;
  }

  private end(key: string): void {
    this._inFlight.update(set => {
      const next = new Set(set);
      next.delete(key);
      return next;
    });
  }
}
