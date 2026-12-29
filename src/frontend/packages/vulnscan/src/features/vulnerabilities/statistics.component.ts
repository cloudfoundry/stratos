import { ChangeDetectionStrategy, Component, computed, inject, input, resource, signal } from '@angular/core';
import { SignalListShownColumn } from '@stratosui/core';
import { Filters, Foundation, VulnscanHost, mergePackages } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { CardsComponent } from './cards.component';
import { MissingCf } from './coverage';
import { ViewKind } from './filters';
import { lastRead } from './last-read';
import { RowListConfig, askLists } from './lists';
import { PAGE_STATISTICS } from './page-statistics';
import { Facts, Order, nothingFound, statistics } from './statistics';

/** The cards that a view shows in place of its rows. */
@Component({
  selector: 'app-vulnscan-statistics',
  standalone: true,
  imports: [CardsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block p-4 text-sm text-content-text' },
  template: `
    @if (nothing()) {
      <p data-test="nothing-found">No vulnerabilities found for these filters</p>
    } @else {
      <app-vulnscan-cards [groups]="groups()" [(order)]="order" />
    }
  `,
})
export class StatisticsComponent {
  readonly kind = input.required<ViewKind>();
  /** The columns on show, in their order. */
  readonly columns = input.required<readonly SignalListShownColumn[]>();
  readonly list = input.required<Pick<RowListConfig<unknown>, 'rows' | 'failed'>>();
  /** By app: whether the rows are all of the findings. */
  readonly part = input<Facts['part']>('all');
  readonly foundations = input.required<Foundation[]>();
  readonly filters = input.required<Filters>();
  readonly missing = input.required<MissingCf[]>();

  private readonly host: VulnscanHost = inject(VULNSCAN_HOST);
  private readonly page = inject(PAGE_STATISTICS);

  protected readonly order = signal<Order>('newest');

  // Only the first findings are here: the scanners count all of them per package.
  private readonly wantsPackages = computed(() => this.part() === 'maxed' && this.columns().some(c => c.key === 'package'));
  private readonly packages = resource({
    // Computed apart from the columns: a change of another one asks nothing.
    params: computed(() => (this.wantsPackages() ? { fs: this.foundations(), f: this.filters() } : undefined)),
    loader: async ({ params, abortSignal }) => {
      const outcomes = await askLists(this.host, params.fs, params.f, 'packages', abortSignal);
      return { rows: outcomes.some(o => o.ok) ? mergePackages(outcomes) : undefined, partial: outcomes.some(o => !o.ok) };
    },
  });
  private readonly lastPackages = lastRead(this.packages);

  private readonly facts = computed<Facts>(() => {
    const failed = this.list().failed();
    return {
      kind: this.kind(),
      columns: this.columns(),
      rows: this.list().rows(),
      part: this.part(),
      leftOut: new Set(failed.map(o => o.foundation.id)),
      partial: failed.length + this.missing().length > 0,
      summary: this.page.summary(),
      summaryReading: this.page.summaryReading(),
      apps: this.page.apps(),
      appsReading: this.page.appsReading(),
      packages: this.lastPackages()?.rows,
      packagesReading: this.packages.isLoading(),
      packagesPartial: !!this.lastPackages()?.partial || this.missing().length > 0,
      foundations: this.foundations(),
      missing: this.missing().length > 0,
      order: this.order(),
      appLink: this.host.links.app,
    };
  });
  protected readonly nothing = computed(() => nothingFound(this.facts()));
  protected readonly groups = computed(() => statistics(this.facts()));
}
