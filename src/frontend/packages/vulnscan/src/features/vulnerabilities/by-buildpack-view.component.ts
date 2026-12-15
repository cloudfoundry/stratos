import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { SignalListComponent } from '@stratosui/core';
import { Filters, Foundation, mergeBuildpacks, sumSeverities } from '@stratosui/vulnscan-core';

import { MissingCf } from './coverage';
import { ListReport, aggregateRows, rowList, severityCounts, severityCountsKey, sumTexts } from './lists';

/** The buildpacks the filtered apps' droplets were made with, each with the droplets' vulnerabilities, merged over the CFs. */
@Component({
  selector: 'app-vulnscan-by-buildpack-view',
  standalone: true,
  imports: [SignalListComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col min-h-96 flex-1', '[attr.aria-busy]': "list().state() === 'updating' || null" },
  template: `
    <p data-test="count-line" class="mb-2 text-sm text-content-muted">
      Apps and droplets per buildpack, version and stack, with or without vulnerabilities; an app with two droplets of the buildpack counts once.
      An app or droplet with several buildpacks counts on the row of each, a droplet with all its vulnerabilities,
      so the totals of By severity, Apps and Droplets can be larger than the numbers of vulnerabilities, apps and droplets.
    </p>
    <app-signal-list [config]="list()" />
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
      { header: 'Buildpack', key: 'name', sortField: 'name', render: b => b.name, widthHint: '12rem' },
      { header: 'Version', key: 'version', sortField: 'version', render: b => b.version, widthHint: '8rem' },
      { header: 'Stack', key: 'stack', sortField: 'stack', render: b => b.stack, widthHint: '8rem' },
      { header: 'By severity', key: 'severity', sortField: b => severityCountsKey(b.by_severity), render: b => severityCounts(b.by_severity), widthHint: '14rem' },
      { header: 'Apps', key: 'apps', sortField: 'apps', render: b => String(b.apps), widthHint: '5rem' },
      { header: 'Droplets', key: 'droplets', sortField: 'droplets', render: b => String(b.droplets), widthHint: '5rem' },
    ],
    getRowKey: b => JSON.stringify([b.name, b.version, b.stack]),
    itemName: 'buildpack',
    emptyMessage: 'No buildpacks found for these filters',
    loadingMessage: 'Reading buildpacks…',
    missing: this.missing,
    changed: this.changed,
    retried: this.retried,
    totals: buildpacks => ({ ...sumTexts(buildpacks, ['apps', 'droplets']), severity: severityCounts(sumSeverities(buildpacks)) }),
  });
}
