import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { createBasicStoreModule } from "@test-framework/core-test.helper";

import { CoreTestingModule } from "@test-framework/core-test.modules";
import { CoreModule } from '../../../core/core.module';
import { CodeBlockComponent } from './code-block.component';

@Component({
  template: `<app-code-block>cf login</app-code-block><app-code-block copyLabel="Copy the target">{{ line() }}</app-code-block>`,
  imports: [CodeBlockComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class HostComponent {
  readonly line = signal('one');
}

describe('CodeBlockComponent', () => {
  let component: CodeBlockComponent;
  let fixture: ComponentFixture<CodeBlockComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
      imports: [
        CodeBlockComponent, // Now standalone
        CoreModule,
        CoreTestingModule,
        createBasicStoreModule(),
      ]
    });
      TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(CodeBlockComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  it('copies the text it shows, also after a change', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const host = TestBed.createComponent(HostComponent);
    await host.whenStable();
    const buttons: HTMLButtonElement[] = [...host.nativeElement.querySelectorAll('button')];
    expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['Copy to clipboard', 'Copy the target']);

    buttons.forEach(b => b.click());
    host.componentInstance.line.set('two');
    await host.whenStable();
    buttons[1].click();
    expect(writeText.mock.calls.map(c => c[0])).toEqual(['cf login', 'one', 'two']);
    writeText.mockRestore();
  });
});
