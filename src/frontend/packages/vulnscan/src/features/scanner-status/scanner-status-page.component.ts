import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, resource, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PageHeaderComponent, ScrollStopDirective } from '@stratosui/core';
import { BuildpackCount, CoverageReport, Outcome, ScannerStatus, Status, loadBuildpacks, loadStatus } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { PageSwitchComponent } from '../org-summary/page-switch.component';
import { focusAfterRetry, pageAccess } from '../page-access';
import { coverageLine, isAbort } from '../vulnerabilities/coverage';
import type { ViewKind } from '../vulnerabilities/filters';
import { lastRead } from '../vulnerabilities/last-read';
import { counted } from '../vulnerabilities/lists';

/** The scanner's words for how far an app or droplet is scanned, in the order they are told. One that is not here is told as it is. */
const STATES: Record<string, string> = {
  scanned: 'scanned',
  stale: 'scanned, due to be scanned again',
  pending: 'being scanned',
  unscanned: 'not scanned yet',
  failed: 'failed to scan',
  unsupported: 'not supported',
  no_droplet: 'without a droplet',
};

function told(counts: Record<string, number> | null | undefined, words: Record<string, string> = {}): string[] {
  const order = Object.keys(words);
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  return Object.entries(counts ?? {}).filter(([, n]) => n > 0)
    .sort(([a, m], [b, n]) => rank(a) - rank(b) || n - m || a.localeCompare(b))
    .map(([key, n]) => `${n} ${words[key] ?? key}`);
}

function ageOf(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number') {
    return 'not known';
  }
  const hours = Math.floor(seconds / 3600);
  return hours < 48 ? counted(hours, 'hour') : counted(Math.floor(hours / 24), 'day');
}

interface Shown {
  id: string;
  name: string;
  status?: Status;
  coverage?: CoverageReport;
  problems: string[];
  /** `view` is the view of the vulnerability list that has what the block counts. */
  counts: { test: string; title: string; lines: string[]; view?: ViewKind }[];
}

function shown({ foundation, status, coverage }: ScannerStatus, buildpacks: Outcome<BuildpackCount> | undefined): Shown {
  const s = status.ok ? status.value : undefined;
  const c = coverage.ok ? coverage.value : undefined;
  const b = buildpacks?.ok && buildpacks.value.names > 0 ? buildpacks.value : undefined;
  return {
    id: foundation.id,
    name: foundation.name,
    status: s,
    coverage: c,
    problems: [
      ...(c?.last_complete_pass && !c.last_pass_ok ? ['The last check for new apps did not finish'] : []),
      ...(s?.dbs ?? []).filter(db => db.stale).map(db => `The vulnerability database of ${db.engine} is out of date, so newer vulnerabilities are not in it`),
      ...(c && c.db_stale_apps > 0 ? [`The results of ${counted(c.db_stale_apps, 'app')} come from an old vulnerability database`] : []),
      ...(c && c.unparsed_runtime_droplets > 0
        ? [`${counted(c.unparsed_runtime_droplets, 'running droplet')} ${c.unparsed_runtime_droplets === 1 ? 'has' : 'have'} a program whose version could not be read`] : []),
    ],
    counts: [
      ...(c ? [
        { test: 'apps', title: `Apps (${c.apps})`, lines: told(c.app_states, STATES) },
        { test: 'droplets', title: `Current droplets (${c.droplets})`, lines: told(c.droplet_states, STATES) },
      ] : []),
      ...(b ? [{ test: 'buildpacks', title: `Buildpacks (${b.names})`, lines: [`in ${counted(b.droplets, 'droplet')} with findings`], view: 'buildpack' as const }] : []),
      ...(c ? [{ test: 'failures', title: 'Reasons of failed scans', lines: told(c.failure_reasons) }] : []),
    ].filter(({ lines }) => lines.length > 0),
  };
}

/** How the scanner of each CF is doing, for a viewer who may see the whole CF. */
@Component({
  selector: 'app-vulnscan-scanner-status-page',
  standalone: true,
  imports: [DatePipe, PageHeaderComponent, PageSwitchComponent, RouterLink, ScrollStopDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './scanner-status-page.component.html',
})
export class ScannerStatusPageComponent {
  private readonly host = inject(VULNSCAN_HOST);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly retry = viewChild<ElementRef<HTMLElement>>('retry');

  private readonly at = pageAccess();
  readonly listed = this.at.listed;
  readonly pages = this.at.pages;
  readonly reading = this.at.reading;
  readonly failure = this.at.failure;
  readonly again = this.at.again;
  /** Every CF that answered says the viewer may not see the whole of it. */
  readonly none = computed(() => this.at.answered() && !this.pages()!.scannerStatus);

  private readonly whole = computed(() => {
    const fs = (this.at.access() ?? []).flatMap(o => (o.ok && o.value.foundation_scope ? [o.foundation] : []));
    return fs.length > 0 ? fs : undefined;
  });
  private readonly statusRes = resource({
    params: () => this.whole(),
    loader: ({ params, abortSignal }) => loadStatus(this.host, params, abortSignal),
  });
  private readonly status = lastRead(this.statusRes);
  private readonly buildpacksRes = resource({
    params: () => this.whole(),
    loader: ({ params, abortSignal }) => loadBuildpacks(this.host, params, abortSignal),
  });
  private readonly buildpacks = lastRead(this.buildpacksRes);
  /** By endpoint id; a CF whose count is still being read has none. */
  private readonly buildpacksOf = computed(() => new Map((this.buildpacks() ?? []).map(o => [o.foundation.id, o])));
  readonly asking = computed(() => this.reading() || this.statusRes.isLoading());
  private readonly accessFailed = computed(() => !!this.at.access()?.some(o => !o.ok));
  readonly offersRefresh = computed(() => !!this.whole() || this.accessFailed());

  readonly scanners = computed(() =>
    (this.status() ?? []).filter(s => s.status.ok || s.coverage.ok).map(s => shown(s, this.buildpacksOf().get(s.foundation.id))));
  readonly gaps = computed(() => [
    ...(this.at.access() ?? []).flatMap(o => (o.ok ? [] : [coverageLine(o, 'what you may see of it could not be read')])),
    ...(this.status() ?? []).flatMap(({ foundation, status, coverage }) => {
      const buildpacks = this.buildpacksOf().get(foundation.id);
      if (!status.ok && !coverage.ok) {
        return [coverageLine(status, 'its scanner gave no status')];
      }
      // A reason that is the same for every answer, such as a refused session, is told once.
      return [...new Set([
        ...(status.ok ? [] : [coverageLine(status, 'its engines and databases could not be read', true)]),
        ...(coverage.ok ? [] : [coverageLine(coverage, 'how much of it is scanned could not be read', true)]),
        ...(!buildpacks || buildpacks.ok ? [] : [coverageLine(buildpacks, 'its buildpacks could not be read', true)]),
      ])];
    }),
  ]);
  readonly error = computed(() => {
    const error = [this.statusRes.error(), this.buildpacksRes.error()].find(e => e && !isAbort(e));
    return error ? `The scanners could not be asked: ${error.message}` : '';
  });

  protected readonly ageOf = ageOf;

  constructor() {
    focusAfterRetry(() => !!this.failure(), this.retry, this.heading);
  }

  refresh(): void {
    if (this.asking()) {
      return;
    }
    // With new access the CFs are new too, and their status is asked for them.
    if (this.accessFailed()) {
      this.again();
    } else {
      this.statusRes.reload();
      this.buildpacksRes.reload();
    }
  }
}
