import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, resource, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { PageHeaderComponent } from '@stratosui/core';
import { loadAccess, pagesFor } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { isAbort } from '../vulnerabilities/coverage';
import { OrgSummaryComponent } from './org-summary.component';
import { PageSwitchComponent } from './page-switch.component';
import { Shown, readShown, shownParams } from './shown';

/** The page of the org summaries: whether there are any for the viewer, and what they show, in the URL query. */
@Component({
  selector: 'app-vulnscan-org-summary-page',
  standalone: true,
  imports: [PageHeaderComponent, OrgSummaryComponent, PageSwitchComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-page-header>
      <h1 #heading tabindex="-1" class="outline-none">Org vulnerabilities</h1>
    </app-page-header>

    <div class="flex-1 min-h-0 p-4 flex flex-col gap-4 text-content-text">
      @if (pages()?.vulnerabilities) {
        <app-vulnscan-page-switch page="orgs" />
      }
      @if (failure()) {
        <div class="flex flex-wrap items-center gap-3">
          <p role="alert" data-test="load-error" class="text-sm text-danger-700 dark:text-danger-300">{{ reading() ? '' : failure() }}</p>
          <button #retry type="button" data-test="listing-retry" class="btn btn-secondary" [attr.aria-disabled]="reading() || null" (click)="again()">Retry</button>
        </div>
      }
      <div role="status">
        @if (listed()?.served?.length === 0) {
          <p data-test="no-scanner">No connected Cloud Foundry endpoint has a scanner</p>
        } @else if (none()) {
          <p data-test="none-visible">No org summaries are visible to you</p>
        } @else if (!pages() && !failure()) {
          <p class="text-sm text-content-muted">Asking the scanners…</p>
        }
      </div>
      @if (ready()) {
        <app-vulnscan-org-summary [foundations]="listed()!.served" [shown]="shown()" (shownChange)="show($event)" />
      }
    </div>
  `,
})
export class OrgSummaryPageComponent {
  private readonly host = inject(VULNSCAN_HOST);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly retry = viewChild<ElementRef<HTMLElement>>('retry');

  readonly shown = computed(() => readShown(key => this.query().getAll(key)));

  private readonly listedRes = resource({ loader: ({ abortSignal }) => this.host.foundations(abortSignal) });
  readonly listed = computed(() => (this.listedRes.hasValue() ? this.listedRes.value() : undefined));
  private readonly accessRes = resource({
    params: () => this.listed()?.served,
    loader: ({ params, abortSignal }) => loadAccess(this.host, params, abortSignal),
  });
  private readonly access = computed(() => (this.accessRes.hasValue() ? this.accessRes.value() : undefined));
  readonly pages = computed(() => {
    const access = this.access();
    return access && pagesFor(access);
  });

  readonly reading = computed(() => this.listedRes.isLoading() || this.accessRes.isLoading());
  readonly failure = computed(() => {
    const listing = this.listedRes.error();
    if (listing && !isAbort(listing)) {
      return `The Cloud Foundry endpoints with a scanner could not be listed: ${listing.message}`;
    }
    const access = this.accessRes.error();
    return access && !isAbort(access) ? `The scanners could not be asked: ${access.message}` : '';
  });
  /** Every CF that answered says there is none for the viewer. */
  readonly none = computed(() => !!this.access()?.some(o => o.ok) && !this.pages()!.orgSummary);
  // Without an answer about access from any CF, the summaries say what is wrong with each.
  readonly ready = computed(() => !!this.pages() && this.listed()!.served.length > 0 && !this.none());

  constructor() {
    // Retry goes once it has worked: focus on it moves to the heading
    // instead of being lost (WCAG 2.4.3).
    effect(() => {
      if (!this.failure() && document.activeElement === this.retry()?.nativeElement) {
        this.heading()?.nativeElement.focus();
      }
    });
  }

  again(): void {
    if (!this.reading()) {
      (this.listedRes.error() ? this.listedRes : this.accessRes).reload();
    }
  }

  show(shown: Shown): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: shownParams(shown) });
  }
}
