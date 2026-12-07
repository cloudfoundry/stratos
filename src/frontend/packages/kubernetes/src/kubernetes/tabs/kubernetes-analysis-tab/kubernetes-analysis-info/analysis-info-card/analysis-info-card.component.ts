import { httpResource } from '@angular/common/http';
import { Component, computed, input, linkedSignal, ChangeDetectionStrategy } from '@angular/core';
import { marked } from 'marked';

@Component({
  selector: 'app-analysis-info-card',
  templateUrl: './analysis-info-card.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class AnalysisInfoCardComponent {

  private renderer = new marked.Renderer();
  private parser = new marked.Parser();

  readonly analyzer = input<any>({});

  // An analyzer without a description URL keeps the last description.
  private readonly descriptionUrl = linkedSignal<string | undefined, string | undefined>({
    source: () => this.analyzer()?.descriptionUrl,
    computation: (url, previous) => url || previous?.value,
  });

  private readonly description = httpResource.text(() => this.descriptionUrl());

  // The analyzer's description as HTML.
  readonly content = computed(() => {
    if (this.description.hasValue()) {
      return marked(this.description.value(), { renderer: this.renderer }) as string;
    }
    const error = this.description.error() as { cause?: { status?: number }, status?: number } | undefined;
    if (!error) {
      return '';
    }
    return (error.cause ?? error).status === 404
      ? '<h1>Unable to load description for this Analyzer</h1>'
      : '<h1>An error occurred retrieving description for this Analyzer</h1>';
  });

  constructor() {
    this.renderer.link = ({ href, title, tokens }: { href: string; title?: string | null; tokens: any }) => `<a target="_blank" title="${title ?? ''}" href="${href}">${this.parser.parseInline(tokens)}</a>`;
    this.renderer.code = ({ text }: { text: string }) => `<code>${text}</code>`;
  }

}
