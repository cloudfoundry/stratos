import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, model, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { Card, CardGroup, Order } from './statistics';

/** Draws the cards of Statistics: a grid of them under each heading. */
@Component({
  selector: 'app-vulnscan-cards',
  standalone: true,
  imports: [NgTemplateOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-4 text-sm text-content-text' },
  template: `
    <ng-template #written let-text let-spoken="spoken"><span aria-hidden="true">{{ text }}</span><span class="sr-only">{{ spoken }}</span></ng-template>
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
  `,
})
export class CardsComponent {
  readonly groups = input.required<readonly CardGroup[]>();
  /** For the cards whose order the person chooses. */
  readonly order = model<Order>('newest');

  protected readonly orders: readonly { order: Order; label: string }[] = [{ order: 'newest', label: 'Newest' }, { order: 'most', label: 'Most' }];
  private readonly opened = signal<ReadonlySet<string>>(new Set());

  protected isOpen(card: Card): boolean {
    return !!card.all && this.opened().has(card.id);
  }

  protected toggle({ id }: Card): void {
    this.opened.update(opened => new Set(opened.has(id) ? [...opened].filter(other => other !== id) : [...opened, id]));
  }
}
