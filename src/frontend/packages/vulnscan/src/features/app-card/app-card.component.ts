import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, Injector, computed, inject, input, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StratosAppSummaryCard } from '@stratosui/core';
import { sumSeverities } from '@stratosui/vulnscan-core';

import { UNSEEN, VulnscanApps } from '../app-tab/app-scan.service';
import { severityCounts } from '../vulnerabilities/lists';

/**
 * The app's findings by severity over the droplets it runs, on the
 * Summary tab, with the last successful scan and a link to the tab. It
 * is left out while no scanner serves the app's Cloud Foundry.
 */
@StratosAppSummaryCard({
  hidden: (cfGuid: string) => inject(VulnscanApps).hidden$(cfGuid, inject(Injector)),
})
@Component({
  selector: 'app-vulnscan-app-card',
  standalone: true,
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let s = scan();
    @if (s && s.state !== 'hidden') {
      <div class="block h-full rounded border border-[color:var(--card-border)] bg-[var(--card-bg)] p-4 text-[color:var(--content-text)]"
           role="group" aria-labelledby="vulnscan-app-card-title">
        <h2 id="vulnscan-app-card-title" class="card-title">Vulnerabilities</h2>
        @if (s.state === 'ok') {
          <p data-test="of" class="mt-2 text-sm text-content-muted">Running droplets</p>
          <p data-test="counts">{{ counts() }}</p>
          <p data-test="last-scan" class="text-sm text-content-muted">Last successful scan:
            @if (lastSuccess(); as last) { {{ last | date: 'medium' }} } @else { none }
          </p>
          <a data-test="tab-link" class="text-sm underline" [routerLink]="['/applications', cfGuid(), appGuid(), 'vulnerabilities']">Details</a>
        } @else if (s.state === 'unseen') {
          <p data-test="unseen" class="mt-2 text-sm text-content-muted">{{ unseen }}</p>
        } @else {
          <p data-test="failed" role="alert" class="mt-2 text-sm">{{ failedLine() }}</p>
        }
      </div>
    }
  `,
})
export class AppCardComponent {
  readonly cfGuid = input.required<string>();
  readonly appGuid = input.required<string>();

  protected readonly unseen = UNSEEN;
  private readonly apps = inject(VulnscanApps);
  private readonly res = resource({
    params: () => ({ cf: this.cfGuid(), app: this.appGuid() }),
    loader: ({ params, abortSignal }) => this.apps.load(params.cf, params.app, abortSignal),
  });
  readonly scan = computed(() => (this.res.hasValue() ? this.res.value() : undefined));

  readonly counts = computed(() => {
    const s = this.scan();
    return s?.state === 'ok' ? `Findings by severity: ${severityCounts(sumSeverities(s.app.running))}` : '';
  });
  readonly lastSuccess = computed(() => {
    const s = this.scan();
    return s?.state === 'ok' ? s.app.last_success : undefined;
  });
  readonly failedLine = computed(() => {
    const s = this.scan();
    return s?.state === 'failed' ? s.line : '';
  });
}
