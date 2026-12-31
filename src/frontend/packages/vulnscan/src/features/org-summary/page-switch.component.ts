import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Params, RouterLink } from '@angular/router';
import { pagesFor } from '@stratosui/vulnscan-core';
import { map } from 'rxjs';

export type PageKind = 'apps' | 'orgs' | 'cve' | 'status';
type Offered = ReturnType<typeof pagesFor>;

const PAGES: readonly { kind: PageKind; label: string; link: string; offer: keyof Offered }[] = [
  { kind: 'apps', label: 'Apps', link: '/vulnscan', offer: 'vulnerabilities' },
  { kind: 'orgs', label: 'Orgs', link: '/vulnscan/orgs', offer: 'orgSummary' },
  { kind: 'cve', label: 'Look up a CVE', link: '/vulnscan/cve', offer: 'cveLookup' },
  { kind: 'status', label: 'Scanner status', link: '/vulnscan/status', offer: 'scannerStatus' },
];

/** The filters that mean the same on the pages of apps and orgs. The other pages keep them for the way back. */
const KEPT = ['cf', 'without_cf', 'org', 'without_org', 'severity', 'droplets'];

function kept(query: ParamMap): Params {
  return Object.fromEntries(KEPT.filter(key => query.has(key)).map(key => [key, query.getAll(key)]));
}

/** The way between the vulnerability pages that the viewer may see, when there is more than one. */
@Component({
  selector: 'app-vulnscan-page-switch',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (pages().length > 1) {
      <nav aria-label="Vulnerability pages" class="inline-flex flex-wrap items-center self-start rounded-lg border border-content-border bg-content-bg p-1">
        @for (p of pages(); track p.kind) {
          <a [routerLink]="p.link" [queryParams]="params()" [attr.data-test]="'switch-' + p.kind" [attr.aria-current]="page() === p.kind ? 'page' : null"
             class="px-3 py-1 text-sm font-medium rounded-md transition-colors duration-200"
             [class.bg-primary]="page() === p.kind" [class.text-on-primary]="page() === p.kind"
             [class.text-content-text]="page() !== p.kind" [class.hover:bg-content-secondary]="page() !== p.kind">{{ p.label }}</a>
        }
      </nav>
    }
  `,
})
export class PageSwitchComponent {
  readonly page = input.required<PageKind>();
  readonly offered = input.required<Offered>();
  protected readonly pages = computed(() => PAGES.filter(p => this.offered()[p.offer]));
  protected readonly params = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map(kept)), { requireSync: true });
}
