import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, OnInit, input, signal, viewChild } from '@angular/core';

import { CopyToClipboardComponent } from '../copy-to-clipboard/copy-to-clipboard.component';

@Component({
  selector: 'app-code-block',
  standalone: true,
  imports: [
    CommonModule,
    CopyToClipboardComponent
  ],
  templateUrl: './code-block.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class CodeBlockComponent implements OnInit, OnDestroy {

  readonly hideCopy = input<boolean>();
  readonly codeBlockStyle = input<string>();
  readonly copyLabel = input('Copy to clipboard');
  readonly text = signal('');
  private observer!: MutationObserver;

  readonly code = viewChild.required<ElementRef>('preBlock');

  ngOnInit(): void {
    const readText = () => this.text.set(this.code().nativeElement.innerText.trim());
    // A text that never changes is there already.
    readText();
    this.observer = new MutationObserver(readText);
    const config: MutationObserverInit = {
      // attributeFilter: string[];
      attributeOldValue: true,
      attributes: true,
      characterData: true,
      characterDataOldValue: true,
      childList: true,
      subtree: true,
    };
    this.observer.observe(this.code().nativeElement, config);
  }

  ngOnDestroy() {
    this.observer?.disconnect();
  }
}
