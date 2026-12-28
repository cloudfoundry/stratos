import { ChangeDetectionStrategy, Component, ElementRef, computed, input, output, viewChild } from '@angular/core';
import { CoverageReport, DropletGroup, Outcome, Summary, SummaryView } from '@stratosui/vulnscan-core';

import { MissingCf, inSentence } from './coverage';
import { instancesOf, severityCounts } from './lists';

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

function affected(groups: DropletGroup[], byGroup: Record<DropletGroup, number>, apps: number, of: SummaryView['of']): string {
  const inApps = of ? `${apps} of ${count(of.apps, 'app')}${instancesOf(of.instances)}` : count(apps, 'app');
  return `${count(groups.reduce((n, g) => n + byGroup[g], 0), 'droplet')} affected, in ${inApps}`;
}

/** The affected droplets and their apps over the CFs whose totals were read, and whether some are missing. */
export function affectedTotal(s: SummaryView, missing: MissingCf[]): string {
  const total = affected(s.groups, s.affectedDroplets, s.affectedApps, s.of);
  return s.incomplete.length + missing.length > 0 ? `${total} of the Cloud Foundry endpoints that could be read` : total;
}

/**
 * Whether some totals are missing that can come when they are asked for
 * again: not those of a CF that no scanner serves.
 */
export function totalsFailed(s: SummaryView | undefined): boolean {
  return (s?.incomplete ?? []).some(o => !o.ok && o.coverage !== 'not_served');
}

/**
 * The affected droplets over the CFs whose totals could be read, and
 * each CF's own. A CF without them shows a dash, never 0, and so does the
 * total when there are none at all.
 */
@Component({
  selector: 'app-vulnscan-totals',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-label="Totals" class="flex flex-col gap-1" [attr.aria-busy]="loading() || null">
      @if (summary(); as s) {
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p id="vulnscan-affected-total" data-test="affected-total" class="text-lg font-medium text-content-text">{{ total() }}</p>
          @if (failed()) {
            <!-- Looks like the Retry of the lists. The text beside it says what it retries, as that one can be on the page too.
                 While the totals are read it is off but stays, so focus is still on it when they fail again. -->
            <button #retry type="button" data-test="totals-retry" aria-describedby="vulnscan-affected-total"
                    class="inline-flex items-center gap-1.5 self-center px-3 py-1.5 rounded font-semibold text-sm bg-primary text-on-primary hover:bg-primary/90 transition-all duration-150 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
                    [attr.aria-disabled]="loading() || null" (click)="retried.emit()">
              <span aria-hidden="true" class="material-icons text-base leading-none">refresh</span>
              Retry
            </button>
          }
          @if (loading()) {
            <p data-test="totals-reading" class="text-sm text-content-muted">Updating the totals…</p>
          }
        </div>
        <p data-test="by-severity" class="text-sm text-content-muted">By severity: {{ bySeverity() }}</p>
        @if (unreadRuntimes()) {
          <p data-test="unread-runtimes" class="text-sm text-content-muted">{{ unreadRuntimes() }}</p>
        }
        @if (perCf()) {
          <ul class="flex flex-wrap gap-x-4 text-sm text-content-text">
            @for (o of s.outcomes; track o.foundation.id) {
              <li data-test="cf-total">{{ o.foundation.name }}:
                @if (o.ok) { {{ ofOne(s, o.value) }} } @else { <span title="The totals of this Cloud Foundry could not be read">—</span> }
              </li>
            }
            @for (m of missing(); track m.id) {
              <li data-test="cf-total">{{ m.name }}: <span title="Not asked: no scanner answers for this Cloud Foundry here">—</span></li>
            }
          </ul>
        }
      } @else if (loading()) {
        <p class="text-sm text-content-muted">Reading the totals…</p>
      }
    </section>
  `,
})
export class TotalsComponent {
  readonly summary = input<SummaryView | undefined>();
  /** CFs the filters name that were not asked. */
  readonly missing = input<MissingCf[]>([]);
  /** Why there are no totals; empty when a CF gave its own. */
  readonly none = input('');
  /** The next totals are being read: those given, if any, are the last ones. */
  readonly loading = input(false);
  /** Each CF's coverage answer; none until they are read. */
  readonly runtimes = input<Outcome<CoverageReport>[] | undefined>();
  /** The person asks for the totals again. */
  readonly retried = output<void>();

  private readonly retry = viewChild<ElementRef<HTMLElement>>('retry');
  protected readonly failed = computed(() => totalsFailed(this.summary()));

  private readonly partial = computed(() => (this.summary()?.incomplete.length ?? 0) > 0 || this.missing().length > 0);

  readonly total = computed(() => {
    const s = this.summary();
    if (!s) {
      return '';
    }
    return this.none() ? `Droplets affected: — (${inSentence(this.none())})` : affectedTotal(s, this.missing());
  });

  readonly bySeverity = computed(() => {
    const s = this.summary();
    if (!s || this.none()) {
      return '—';
    }
    const counts = severityCounts(s.bySeverity);
    return s.alsoReported > 0 ? `${counts}; ${s.alsoReported} of these reported only by a second engine` : counts;
  });

  /** The running droplets with a runtime that could not be read, over the CFs that answered. No filter is applied to them. */
  readonly unreadRuntimes = computed(() => {
    const outcomes = this.runtimes();
    // With no scanner asked for totals, there are none to stand with.
    if (!outcomes || this.summary()?.outcomes.length === 0) {
      return '';
    }
    const what = 'Running droplets with an unreadable runtime:';
    const counts = outcomes.flatMap(o => (o.ok ? [o.value.unparsed_runtime_droplets] : []));
    if (counts.length === 0) {
      return `${what} —`;
    }
    const some = counts.length < outcomes.length ? ', counting only the Cloud Foundry endpoints that could be read' : '';
    return `${what} ${counts.reduce((sum, n) => sum + n, 0)}${some} (all that you can see, whatever the filters)`;
  });

  /** Each CF's own count: when several are asked, or any is missing. */
  readonly perCf = computed(() => (this.summary()?.outcomes.length ?? 0) + this.missing().length > 1 || this.partial());

  /** Whether focus is on Retry, which goes once the totals are there. */
  retryFocused(): boolean {
    return document.activeElement === this.retry()?.nativeElement;
  }

  protected ofOne(s: SummaryView, own: Summary): string {
    return affected(s.groups, own.affected_droplets, own.affected_apps,
      own.apps_total !== undefined && own.instances ? { apps: own.apps_total, instances: own.instances } : undefined);
  }
}
