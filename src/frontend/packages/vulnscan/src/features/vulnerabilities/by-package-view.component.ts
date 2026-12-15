import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { SignalListComponent } from '@stratosui/core';
import { Filters, Foundation, mergePackages, sumSeverities } from '@stratosui/vulnscan-core';

import { MissingCf } from './coverage';
import { ListReport, aggregateRows, rowList, severityCounts, severityCountsKey, sumTexts } from './lists';

/** The packages with vulnerabilities in the filtered apps, merged over the CFs. */
@Component({
  selector: 'app-vulnscan-by-package-view',
  standalone: true,
  imports: [SignalListComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col min-h-96 flex-1', '[attr.aria-busy]': "list().state() === 'updating' || null" },
  template: `
    <p data-test="count-line" class="mb-2 text-sm text-content-muted">
      Apps and droplets per package and version; an app with several vulnerabilities in the package counts once.
      An app or droplet with several of the packages counts on the row of each,
      so the totals of Apps and Droplets can be larger than the numbers of apps and droplets affected.
      The total of Vulnerabilities adds up the numbers of the rows; it is not the number of CVEs, as one CVE can be in several packages.
    </p>
    <app-signal-list [config]="list()" />
  `,
})
export class ByPackageViewComponent {
  readonly foundations = input.required<Foundation[]>();
  readonly filters = input.required<Filters>();
  /** The CFs the filters name that were not asked. */
  readonly missing = input<MissingCf[]>([]);
  readonly changed = output<ListReport>();
  /** The person asks again, after no CF answered. */
  readonly retried = output<void>();

  readonly list = rowList(aggregateRows(this.foundations, this.filters, 'packages', mergePackages), {
    key: 'by-package',
    defaultSort: { field: 'name', direction: 'asc', then: [{ field: 'installed', direction: 'asc' }] },
    columns: [
      { header: 'Package', key: 'name', sortField: 'name', render: p => p.name, widthHint: '14rem' },
      { header: 'Installed', key: 'installed', sortField: 'installed', render: p => p.installed, widthHint: '8rem' },
      // Merged over CFs, the count is the largest any CF gave: a lower bound.
      { header: 'Vulnerabilities', key: 'vulns', sortField: 'vuln_ids', render: p => `at least ${p.vuln_ids}`, widthHint: '9rem' },
      { header: 'By severity', key: 'severity', sortField: p => severityCountsKey(p.by_severity), render: p => severityCounts(p.by_severity), widthHint: '14rem' },
      { header: 'Apps', key: 'apps', sortField: 'apps', render: p => String(p.apps), widthHint: '5rem' },
      { header: 'Droplets', key: 'droplets', sortField: 'droplets', render: p => String(p.droplets), widthHint: '5rem' },
    ],
    getRowKey: p => JSON.stringify([p.name, p.installed]),
    itemName: 'package',
    emptyMessage: 'No vulnerable packages found for these filters',
    loadingMessage: 'Reading packages…',
    missing: this.missing,
    changed: this.changed,
    retried: this.retried,
    totals: packages => ({
      ...sumTexts(packages, ['apps', 'droplets']),
      // Not "at least", as in the rows: the sum is no bound on the number of CVEs.
      vulns: sumTexts(packages, ['vuln_ids']).vuln_ids,
      severity: severityCounts(sumSeverities(packages)),
    }),
  });
}
