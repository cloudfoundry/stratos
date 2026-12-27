import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SignalListShownColumn } from '@stratosui/core';
import { Filters, Foundation, VulnscanHost, mergePackages } from '@stratosui/vulnscan-core';

import { VULNSCAN_HOST } from '../../vulnscan-host';
import { MissingCf } from './coverage';
import { ViewKind } from './filters';
import { lastRead } from './last-read';
import { RowListConfig, askLists } from './lists';
import { PAGE_STATISTICS } from './page-statistics';
import { Card, Facts, Order, nothingFound, statistics } from './statistics';

/** The cards that a view shows in place of its rows. */
@Component({
  selector: 'app-vulnscan-statistics',
  standalone: true,
  imports: [NgTemplateOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-4 p-4 text-sm text-content-text' },
  template: `
    <ng-template #written let-text let-spoken="spoken"><span aria-hidden="true">{{ text }}</span><span class="sr-only">{{ spoken }}</span></ng-template>
    @if (nothing()) {
      <p data-test="nothing-found">No vulnerabilities found for these filters</p>
    } @else {
      @for (group of groups(); track group.title) {
        <section [attr.aria-label]="group.title" class="flex flex-col gap-2">
          <h2 class="text-lg font-semibold">{{ group.title }}</h2>
          <div class="grid items-start gap-3 grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))]">
            @for (card of group.cards; track card.id) {
              <div data-test="card" [attr.data-card]="card.id" class="flex min-w-0 flex-col gap-2 rounded border border-content-border bg-content-bg p-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h3 [id]="'vulnscan-card-' + card.id" class="relative text-base font-semibold">
                    @if (card.spoken) {
                      <ng-container [ngTemplateOutlet]="written" [ngTemplateOutletContext]="{ $implicit: card.title, spoken: card.spoken }" />
                    } @else { {{ card.title }} }
                  </h3>
                  @if (card.orders) {
                    <div role="group" aria-label="Order" class="inline-flex overflow-hidden rounded border border-input-border text-xs">
                      @for (o of orders; track o.order) {
                        <button type="button" [attr.data-test]="'order-' + o.order" [attr.aria-pressed]="order() === o.order" (click)="order.set(o.order)"
                                class="min-h-6 px-2 hover:bg-content-secondary aria-pressed:bg-primary aria-pressed:text-on-primary aria-pressed:font-semibold focus-visible:-outline-offset-4 focus-visible:outline-current">{{ o.label }}</button>
                      }
                    </div>
                  }
                </div>
                @for (note of card.notes; track note) {
                  <p data-test="card-note" class="text-content-muted">{{ note }}</p>
                }
                @if (card.lines.length > 0) {
                  <!-- Open, it scrolls within: a stop for the keyboard, with a name. -->
                  <div [attr.tabindex]="isOpen(card) ? 0 : null" [attr.role]="isOpen(card) ? 'group' : null" [attr.aria-label]="isOpen(card) ? card.spoken ?? card.title : null"
                       [class]="isOpen(card) ? 'max-h-80 overflow-y-auto pr-2' : ''">
                    <ul class="flex flex-col gap-1">
                      @for (line of isOpen(card) ? card.all : card.lines; track $index) {
                        <li class="relative flex items-baseline justify-between gap-3">
                          <span class="min-w-0 wrap-anywhere">
                            @if (line.link) {
                              <!-- The place is in the link: a list of links tells two apps of the same name apart. -->
                              <a class="text-link" [routerLink]="line.link"><span class="underline">{{ line.text }}</span>&ngsp;
                                @if (line.place; as place) {
                                  <span data-test="place" class="block text-xs text-content-muted">
                                    <ng-container [ngTemplateOutlet]="written" [ngTemplateOutletContext]="{ $implicit: place.org + ' / ' + place.space, spoken: 'org ' + place.org + ', space ' + place.space }" />
                                  </span>
                                }
                              </a>&ngsp;
                            } @else if (line.place) {
                              <ng-container [ngTemplateOutlet]="written" [ngTemplateOutletContext]="{ $implicit: line.text, spoken: 'org ' + line.place.org + ', space ' + line.place.space }" />&ngsp;
                            } @else { {{ line.text }} }
                            @if (line.cf) { <span class="text-content-muted">{{ line.cf }}</span> }
                          </span>
                          <span class="shrink-0 max-w-[60%] text-right tabular-nums wrap-anywhere">{{ line.value }}</span>
                        </li>
                      }
                    </ul>
                  </div>
                }
                @if (card.all; as all) {
                  <button type="button" data-test="card-all" class="btn btn-secondary btn-sm self-start" [attr.aria-expanded]="isOpen(card)"
                          [attr.aria-describedby]="'vulnscan-card-' + card.id" (click)="toggle(card)">{{ isOpen(card) ? 'Show less' : 'Show all ' + all.length }}</button>
                }
              </div>
            }
          </div>
        </section>
      }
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

  protected readonly orders: readonly { order: Order; label: string }[] = [{ order: 'newest', label: 'Newest' }, { order: 'most', label: 'Most' }];
  protected readonly order = signal<Order>('newest');
  private readonly opened = signal<ReadonlySet<string>>(new Set());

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

  protected isOpen(card: Card): boolean {
    return !!card.all && this.opened().has(card.id);
  }

  protected toggle({ id }: Card): void {
    this.opened.update(opened => new Set(opened.has(id) ? [...opened].filter(other => other !== id) : [...opened, id]));
  }
}
