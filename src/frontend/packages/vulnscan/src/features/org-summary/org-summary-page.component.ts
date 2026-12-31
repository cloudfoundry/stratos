import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { PageHeaderComponent } from '@stratosui/core';

import { focusAfterRetry, pageAccess } from '../page-access';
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
      @if (pages(); as offered) {
        <app-vulnscan-page-switch page="orgs" [offered]="offered" />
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
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly retry = viewChild<ElementRef<HTMLElement>>('retry');

  readonly shown = computed(() => readShown(key => this.query().getAll(key)));

  private readonly at = pageAccess();
  readonly listed = this.at.listed;
  readonly pages = this.at.pages;
  readonly reading = this.at.reading;
  readonly failure = this.at.failure;
  readonly again = this.at.again;
  /** Every CF that answered says there is none for the viewer. */
  readonly none = computed(() => this.at.answered() && !this.pages()!.orgSummary);
  // Without an answer about access from any CF, the summaries say what is wrong with each.
  readonly ready = computed(() => !!this.pages() && this.listed()!.served.length > 0 && !this.none());

  constructor() {
    focusAfterRetry(() => !!this.failure(), this.retry, this.heading);
  }

  show(shown: Shown): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: shownParams(shown) });
  }
}
