import {  NO_ERRORS_SCHEMA, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { of, Subject } from 'rxjs';

import { MockChartService } from '../../shared/services/chart.service.mock';
import { ChartsService } from '../../shared/services/charts.service';
import { ChartDetailsReadmeComponent, tidyReadmeHtml } from './chart-details-readme.component';

describe('Component: ChartDetailsReadme', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ChartDetailsReadmeComponent],
      providers: [
        
        { provide: ChartsService, useValue: new MockChartService() },

        provideZonelessChangeDetection(),
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
  });

  it('should create an instance', () => {
    const component = TestBed.createComponent(ChartDetailsReadmeComponent);
    expect(component).toBeTruthy();
  });
  it('shows the spinner while the readme loads, then the readme', async () => {
    const readme = new Subject<string>();
    vi.spyOn(TestBed.inject(ChartsService), 'getChartReadme').mockReturnValue(readme as any);
    const fixture = TestBed.createComponent(ChartDetailsReadmeComponent);
    fixture.componentRef.setInput('currentVersion', { id: 'v1' });
    await new Promise(resolve => setTimeout(resolve, 150));
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('app-busy')).not.toBeNull();

    readme.next('# Hello');
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('app-busy')).toBeNull();
    expect(fixture.nativeElement.querySelector('.markdown-body h2')?.textContent).toBe('Hello');
  });

  const render = async (readme: string) => {
    vi.spyOn(TestBed.inject(ChartsService), 'getChartReadme').mockReturnValue(of(readme) as any);
    const fixture = TestBed.createComponent(ChartDetailsReadmeComponent);
    fixture.componentRef.setInput('currentVersion', { id: 'v1' });
    await fixture.whenStable();
    return fixture.nativeElement.querySelector('.markdown-body') as HTMLElement;
  };

  // The page has its own title, and only one heading of the first level.
  it('puts the headings of the readme below the title of the page', async () => {
    const body = await render('# Chart\n\n## Install\n\n<h1 align="center">Logo</h1>\n\n###### Small');
    expect([...body.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(h => h.tagName + ' ' + h.textContent))
      .toEqual(['H2 Chart', 'H3 Install', 'H2 Logo', 'H6 Small']);
  });

  it('keeps the lines of a command block, and what is in angle brackets', async () => {
    const body = await render('```console\nhelm repo update\nhelm install <name>\n```');
    expect(body.querySelector('pre code')?.textContent).toBe('helm repo update\nhelm install <name>\n');
  });

  it('opens a link in a new tab, with a tooltip only if the readme has one', async () => {
    const body = await render('[`one`](https://example.com/1) [two](https://example.com/2 "Second")');
    expect([...body.querySelectorAll('a')].map(a => [a.target, a.getAttribute('title'), a.innerHTML]))
      .toEqual([['_blank', null, '<code>one</code>'], ['_blank', 'Second', 'two']]);
  });
});

describe('tidyReadmeHtml', () => {
  it('drops class, id and style, and adds rel to links', () => {
    const out = tidyReadmeHtml('<div class="fixed inset-0" id="x" style="color:red"><a href="https://e.x" target="_blank">l</a></div>');
    expect(out).not.toContain('class=');
    expect(out).not.toContain('id=');
    expect(out).not.toContain('style=');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('target="_blank"');
  });
});
