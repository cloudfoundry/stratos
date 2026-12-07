
import { HttpHeaders, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, ResourceStatus, computed, inject, input, linkedSignal, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { PreviewableComponent } from '../../previewable-component';

import { marked } from 'marked';
import { SidepanelPreviewComponent } from '../sidepanel-preview/sidepanel-preview.component';
import { MarkdownContentObserverDirective } from './markdown-content-observer.directive';

@Component({
  selector: 'app-markdown-preview',
  templateUrl: './markdown-preview.component.html',
  standalone: true,
  imports: [
    SidepanelPreviewComponent,
    MarkdownContentObserverDirective
],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class MarkdownPreviewComponent implements PreviewableComponent {
  private domSanitizer = inject(DomSanitizer);

  // For a host that binds the document. The side panel passes it to
  // setProps() instead; both land in docUrl.
  readonly documentUrl = input<string>();
  private readonly docUrl = linkedSignal(() => this.documentUrl());

  private readonly doc = httpResource.text(() => this.docUrl() || undefined);

  // A failed fetch, or a help URL with no file behind it: that gets the SPA
  // fallback page, which would otherwise render as the help text.
  readonly unavailable = computed(() => this.doc.status() === 'error' ||
    (this.doc.hasValue() && this.isHtmlPage(this.doc.headers(), this.doc.value())));

  // The rendered document. It keeps the previous document while the next one
  // loads, so the title is taken from the new document's h1 once it shows.
  readonly markdownHtml = linkedSignal<{ status: ResourceStatus; text: string | undefined; unavailable: boolean; }, string>({
    source: () => ({
      status: this.doc.status(),
      text: this.doc.hasValue() ? this.doc.value() : undefined,
      unavailable: this.unavailable(),
    }),
    computation: ({ status, text, unavailable }, previous) => {
      if (unavailable) {
        return '';
      }
      if (status === 'loading' || status === 'reloading' || !text) {
        return previous?.value ?? '';
      }
      return this.render(text);
    },
  });

  // null is a sentinel meaning "title not yet derived from the document";
  // markdownRendered() fills it from the document's h1.
  readonly title = linkedSignal<{ url: string | undefined; unavailable: boolean; }, string | null>({
    source: () => ({ url: this.docUrl(), unavailable: this.unavailable() }),
    computation: ({ url, unavailable }) => !url ? '' : unavailable ? 'Help' : null,
  });

  // strict: the target is in the component's own template, so the query is
  // resolved from ngOnInit onward
  public readonly markdown = viewChild.required<ElementRef>('markdown');

  private parseInline(tokens: any[]): string {
    return tokens.map((token: any) => {
      if (token.type === 'text') {
        return token.raw;
      }
      return token.raw || '';
    }).join('');
  }

  setProps(props: { [key: string]: any, }) {
    this.docUrl.set(props.documentUrl);
  }

  private render(markText: string): string {
    // Basic sanitization - Note: marked no longer supports sanitize option
    const renderer = new marked.Renderer();
    // Ensure links in the readme open in a new tab
    renderer.link = ({ href, title, tokens }: any) => {
      const text = this.parseInline(tokens);
      return `<a target="_blank" href="${href}" ${title ? `title="${title}"` : ''}>${text}</a>`;
    };
    const result = marked(markText, { renderer });
    return typeof result === 'string' ? result : '';
  }

  private isHtmlPage(headers: HttpHeaders | undefined, text: string): boolean {
    const contentType = headers?.get('Content-Type') ?? '';
    return contentType.includes('text/html') || /^\s*<(!doctype|html)/i.test(text);
  }

  public markdownRendered() {
    // Find the page title and move it to the header
    const h1 = this.markdown().nativeElement.getElementsByTagName('h1');
    if (this.title() === null) {
      if (h1.length > 0) {
        window.setTimeout(() => {
          // One render can report several mutations; the first timeout takes the title.
          const titleElement = h1[0];
          if (this.title() !== null || !titleElement) {
            return;
          }
          const titleText = titleElement.innerText;
          titleElement.remove();
          this.title.set(titleText);
        }, 100);
      } else {
        this.title.set('Help');
      }
    }
  }

}
