import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Params, RouterLink } from '@angular/router';
import { map } from 'rxjs';

export type PageKind = 'apps' | 'orgs';

const PAGES: readonly { kind: PageKind; label: string; link: string }[] = [
  { kind: 'apps', label: 'Apps', link: '/vulnscan' },
  { kind: 'orgs', label: 'Orgs', link: '/vulnscan/orgs' },
];

/** The filters that mean the same on both pages. */
const KEPT = ['cf', 'without_cf', 'org', 'without_org', 'severity', 'droplets'];

function kept(query: ParamMap): Params {
  return Object.fromEntries(KEPT.filter(key => query.has(key)).map(key => [key, query.getAll(key)]));
}

/** The way between the vulnerabilities of apps and of orgs, for a viewer who may see both. */
@Component({
  selector: 'app-vulnscan-page-switch',
  standalone: true,
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav aria-label="Vulnerabilities of" class="inline-flex items-center self-start rounded-lg border border-content-border bg-content-bg p-1">
      @for (p of pages; track p.kind) {
        <a [routerLink]="p.link" [queryParams]="params()" [attr.data-test]="'switch-' + p.kind" [attr.aria-current]="page() === p.kind ? 'page' : null"
           class="px-3 py-1 text-sm font-medium rounded-md transition-colors duration-200"
           [class.bg-primary]="page() === p.kind" [class.text-on-primary]="page() === p.kind"
           [class.text-content-text]="page() !== p.kind" [class.hover:bg-content-secondary]="page() !== p.kind">{{ p.label }}</a>
      }
    </nav>
  `,
})
export class PageSwitchComponent {
  readonly page = input.required<PageKind>();
  protected readonly pages = PAGES;
  protected readonly params = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map(kept)), { requireSync: true });
}
