import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';
import { RouterTestingModule } from '@angular/router/testing';
import { createBasicStoreModule } from "@test-framework/core-test.helper";

import { CoreTestingModule } from "@test-framework/core-test.modules";
import { SidepanelPreviewComponent } from '../sidepanel-preview/sidepanel-preview.component';
import { MDAppModule } from './../../../core/md.module';
import { SidePanelService } from './../../services/side-panel.service';
import { MarkdownPreviewComponent } from './markdown-preview.component';

describe('MarkdownPreviewComponent', () => {
  let component: MarkdownPreviewComponent;
  let fixture: ComponentFixture<MarkdownPreviewComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        SidePanelService,
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
      imports: [
        MarkdownPreviewComponent,
        SidepanelPreviewComponent,
        MDAppModule,
        RouterTestingModule,
        CoreTestingModule,
        createBasicStoreModule(),
      ]
    });
      TestBed.compileComponents();
  });

  let httpMock: HttpTestingController;

  beforeEach(() => {
    fixture = TestBed.createComponent(MarkdownPreviewComponent);
    component = fixture.componentInstance;
    httpMock = TestBed.inject(HttpTestingController);
  });

  // The resource sends its request on the next tick.
  function show(url: string) {
    component.setProps({ documentUrl: url });
    TestBed.tick();
    return httpMock.expectOne(url);
  }

  const content = () => fixture.nativeElement.querySelector('.markdown-preview__content')?.textContent;

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // Regression: the document arrives from an HTTP response after the first
  // render. Under zoneless change detection an OnPush view only repaints for
  // signal writes, so a plain field assigned in the subscribe left the help
  // panel empty.
  it('renders the fetched markdown', async () => {
    show('/help.md').flush('Some **help** text');
    await fixture.whenStable();

    expect(content()).toContain('Some help text');
  });

  // The h1 moves from the document to the panel title. A second document
  // replaces the first, and its own h1 becomes the title.
  it('takes the title from each document in turn', async () => {
    show('/one.md').flush('# One\n\nFirst text');
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(component.title()).toBe('One');

    const req = show('/two.md');
    expect(component.title()).toBeNull();
    req.flush('# Two\n\nSecond text');
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve, 150));

    expect(component.title()).toBe('Two');
    expect(content()).toContain('Second text');
    expect(content()).not.toContain('Two');
  });

  // A help URL with no file behind it is answered by the SPA fallback, so the
  // panel rendered the console's own index page as the help text.
  it('says help is unavailable when the server returns an HTML page', async () => {
    show('/missing.md').flush(
      '<!doctype html><html><body>Stratos Javascript is required</body></html>',
      { headers: { 'Content-Type': 'text/html' } }
    );
    await fixture.whenStable();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Help is not available');
    expect(text).not.toContain('Javascript is required');
    expect(component.title()).toBe('Help');
  });

  it('says help is unavailable when the fetch fails', async () => {
    show('/gone.md').flush('', { status: 404, statusText: 'Not Found' });
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain('Help is not available');
  });
});
