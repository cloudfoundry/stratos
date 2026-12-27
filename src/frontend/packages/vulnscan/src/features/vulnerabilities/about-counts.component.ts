import { ChangeDetectionStrategy, Component, ElementRef, computed, input, signal, viewChild } from '@angular/core';
import { closeOnLeave } from '@stratosui/core';

import { ViewKind } from './filters';

const ABOUT: Record<ViewKind, string[]> = {
  app: ['One row per app, droplet, vulnerability and package.'],
  cve: [
    'Apps, droplets and orgs per CVE; an app with the CVE in two packages counts once.',
    'An app, droplet or org with several CVEs counts on the row of each, '
    + 'so the totals of Apps, Droplets and Orgs can be larger than the numbers of apps, droplets and orgs affected.',
  ],
  package: [
    'Apps and droplets per package and version; an app with several vulnerabilities in the package counts once.',
    'An app or droplet with several of the packages counts on the row of each, '
    + 'so the totals of Apps and Droplets can be larger than the numbers of apps and droplets affected.',
    'The total of Vulnerabilities adds up the numbers of the rows; it is not the number of CVEs, as one CVE can be in several packages.',
  ],
  buildpack: [
    'Apps and droplets per buildpack, version and stack, with or without vulnerabilities; an app with two droplets of the buildpack counts once.',
    'An app or droplet with several buildpacks counts on the row of each, a droplet with all its vulnerabilities, '
    + 'so the totals of Apps and Droplets can be larger than the numbers of apps and droplets.',
  ],
};

const STATISTICS = 'In Statistics each card says what it counts. A finding is one vulnerability in one package of one droplet: '
  + 'an app with the same one in two packages or two droplets has two.';

/**
 * A button that opens what the numbers of the view count. The text is
 * placed against the nearest positioned element around it, so that it
 * stays within the page wherever the button wraps to.
 */
@Component({
  selector: 'app-vulnscan-about-counts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button #toggle type="button" data-test="about-counts" [attr.aria-expanded]="open()" [attr.aria-controls]="open() ? 'vulnscan-about-counts' : null"
            class="btn btn-secondary btn-sm" (click)="open.set(!open())">About these counts</button>
    @if (open()) {
      <div id="vulnscan-about-counts" data-test="count-line" role="group" aria-label="About these counts"
           class="absolute left-0 top-full z-30 mt-1 flex w-[min(36rem,100%)] flex-col gap-2 rounded border border-content-border bg-content-bg p-3 text-sm text-content-text shadow-lg">
        @for (line of lines(); track line) {
          <p>{{ line }}</p>
        }
      </div>
    }
  `,
})
export class AboutCountsComponent {
  readonly view = input.required<ViewKind>();
  readonly statistics = input(false);

  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');
  protected readonly open = signal(false);
  protected readonly lines = computed(() => [...ABOUT[this.view()], ...(this.statistics() ? [STATISTICS] : [])]);

  constructor() {
    closeOnLeave(this.open, () => this.toggle().nativeElement.parentElement!, () => this.toggle().nativeElement);
  }
}
