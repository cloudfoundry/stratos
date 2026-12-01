import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterModule } from '@angular/router';

import { IBreadcrumbLink } from './breadcrumbs.types';

// A click that follows the link in place: not one that opens a new tab or
// window, or a middle click.
export function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

@Component({
  selector: 'app-breadcrumbs',
  templateUrl: './breadcrumbs.component.html',
  standalone: true,
  imports: [RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class BreadcrumbsComponent {
  // Presentational only: renders an already-resolved flat trail. Callers own
  // the ?breadcrumbs= key resolution (page-header resolves it reactively).
  // Colour/size are inherited from the host context so the trail sits inline
  // with an adjacent page title.
  readonly breadcrumbs = input<IBreadcrumbLink[] | null>([]);

  activate(event: MouseEvent, crumb: IBreadcrumbLink) {
    if (crumb.action && isPlainClick(event)) {
      event.preventDefault();
      crumb.action();
    }
  }
}
