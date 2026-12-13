import { Component, inject, ChangeDetectionStrategy, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { marked } from 'marked';
import { Observable, of as observableOf } from 'rxjs';
import { catchError, filter, map, switchMap, tap } from 'rxjs/operators';

import { ChartVersion } from '../../shared/models/chart-version';
import { ChartsService } from '../../shared/services/charts.service';
import { LoaderComponent } from '../../loader/loader.component';

@Component({
  selector: 'app-chart-details-readme',
  templateUrl: './chart-details-readme.component.html',

  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    LoaderComponent
  ]
})
export class ChartDetailsReadmeComponent {

  readonly currentVersion = input<ChartVersion>();

  // Nothing renders until the readme arrives, so show the spinner from the start
  public loading = signal(true);
  private renderer = new marked.Renderer();
  private chartsService = inject(ChartsService);

  public readmeContent = toSignal(toObservable(this.currentVersion).pipe(
    filter((currentVersion): currentVersion is ChartVersion => !!currentVersion),
    tap(() => this.loading.set(true)),
    switchMap(currentVersion => this.getReadme(currentVersion)),
  ));

  constructor() {
    const link = this.renderer.link;
    this.renderer.link = function(token) {
      return link.call(this, token).replace('<a ', '<a target="_blank" ');
    };
  }

  // TODO: See #150 - This should not require loading the specific version and then the readme
  private getReadme(currentVersion: ChartVersion): Observable<string> {
    return this.chartsService.getChartReadme(currentVersion).pipe(
      map(resp => {
        this.loading.set(false);
        const result = marked(resp, {
          renderer: this.renderer
        });
        // One level down: the page has its own title. The readme's own HTML too.
        return typeof result === 'string'
          ? tidyReadmeHtml(result.replace(/<(\/?)h([1-5])\b/g, (_tag, slash, level) => `<${slash}h${+level + 1}`))
          : '';
      }),
      catchError((error) => {
        this.loading.set(false);
        if (error.status === 404) {
          return observableOf('<p>No Readme available for this chart</p>');
        } else {
          return observableOf('<p>An error occurred retrieving Readme</p>');
        }
      }));
  }
}

// Readme HTML comes from the chart publisher. Drop attributes that could restyle
// or overlay the page (class, id, style) and make links open without the opener.
export function tidyReadmeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.body.querySelectorAll('*').forEach(el => {
    el.removeAttribute('class');
    el.removeAttribute('id');
    el.removeAttribute('style');
    if (el.tagName === 'A') {
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });
  return doc.body.innerHTML;
}
