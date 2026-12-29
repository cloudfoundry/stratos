import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { SignalListComponent } from '@stratosui/core';
import { Filters, Foundation, mergeBuildpacks } from '@stratosui/vulnscan-core';

import { MissingCf } from './coverage';
import { ListReport, NAME_SORTS, VERSION_SORTS, aggregateRows, rowList, severityCounts, severityCountsKey, sumTexts } from './lists';
import { StatisticsComponent } from './statistics.component';

/** The buildpacks the filtered apps' droplets were made with, each with the droplets' vulnerabilities, merged over the CFs. */
@Component({
  selector: 'app-vulnscan-by-buildpack-view',
  standalone: true,
  imports: [SignalListComponent, StatisticsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col min-h-96 flex-1', '[attr.aria-busy]': "list().state() === 'updating' || null" },
  template: `
    <app-signal-list [config]="list()">
      <ng-template #statistics let-columns>
        <app-vulnscan-statistics kind="buildpack" [columns]="columns" [list]="list()" [foundations]="foundations()" [filters]="filters()" [missing]="missing()" />
      </ng-template>
    </app-signal-list>
  `,
})
export class ByBuildpackViewComponent {
  readonly foundations = input.required<Foundation[]>();
  readonly filters = input.required<Filters>();
  /** The CFs the filters name that were not asked. */
  readonly missing = input<MissingCf[]>([]);
  readonly changed = output<ListReport>();
  /** The person asks again, after no CF answered. */
  readonly retried = output<void>();

  readonly list = rowList(aggregateRows(this.foundations, this.filters, 'buildpacks', mergeBuildpacks), {
    key: 'by-buildpack',
    defaultSort: {
      field: 'name',
      direction: 'asc',
      then: [{ field: 'version', direction: 'asc' }, { field: 'stack', direction: 'asc' }],
    },
    columns: [
      { header: 'Buildpack', key: 'name', sortField: 'name', sorts: NAME_SORTS, render: b => b.name, widthHint: '12rem' },
      { header: 'Version', key: 'version', sortField: 'version', sorts: VERSION_SORTS, render: b => b.version, widthHint: '8rem' },
      { header: 'Stack', key: 'stack', sortField: 'stack', sorts: NAME_SORTS, render: b => b.stack, widthHint: '8rem' },
      { header: 'By severity', key: 'severity', sortField: b => severityCountsKey(b.by_severity), render: b => severityCounts(b.by_severity), widthHint: '14rem' },
      { header: 'Apps', key: 'apps', align: 'numeric', sortField: 'apps', render: b => String(b.apps), widthHint: '5rem' },
      { header: 'Droplets', key: 'droplets', align: 'numeric', sortField: 'droplets', render: b => String(b.droplets), widthHint: '5rem' },
      { header: 'Reported by', key: 'engines', sortField: b => b.engines.join(', '), render: b => b.engines.join(', '), widthHint: '10rem' },
    ],
    getRowKey: b => JSON.stringify([b.name, b.version, b.stack]),
    itemName: 'buildpack',
    emptyMessage: 'No buildpacks found for these filters',
    loadingMessage: 'Reading buildpacks…',
    missing: this.missing,
    changed: this.changed,
    retried: this.retried,
    totals: buildpacks => sumTexts(buildpacks, ['apps', 'droplets']),
  });
}
