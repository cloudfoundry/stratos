import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { MetricsDataService } from '@stratosui/store';
import { describe, it, expect } from 'vitest';

import { MetricsChartComponent } from './metrics-chart.component';

// The chart reads its data through MetricsDataService.observe(), so a
// stubbed observation drives it (the V2 metrics actions an earlier,
// skipped suite waited for were deleted in 2847befc2b).
describe('MetricsChartComponent load failure', () => {
  it('shows why the metrics failed to load instead of an empty chart', async () => {
    const error = signal<string | null>('Error proxying request: dial tcp: i/o timeout (500)');
    const observation = {
      metrics: signal(null).asReadonly(), fetching: signal(false).asReadonly(), error: error.asReadonly(),
      refresh: async () => undefined, stop: () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [MetricsChartComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MetricsDataService, useValue: { observe: () => observation } },
      ],
    });
    const fixture = TestBed.createComponent(MetricsChartComponent);
    fixture.componentRef.setInput('metricsConfig', { request: {} as any, getSeriesName: () => '' });
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[data-test="metrics-chart-error"]')?.textContent)
      .toContain('Failed to load metrics: Error proxying request: dial tcp: i/o timeout (500)');

    error.set(null);
    await fixture.whenStable();
    expect(el.querySelector('[data-test="metrics-chart-error"]')).toBeNull();
  });
});

// An app's charts had no Tab stop: a keyboard user could not reach one to
// hear its name (rule 9 of the keyboard access plan).
describe('MetricsChartComponent keyboard stop', () => {
  it('is one Tab stop named by its title', async () => {
    const observation = {
      metrics: signal(null).asReadonly(), fetching: signal(false).asReadonly(), error: signal(null).asReadonly(),
      refresh: async () => undefined, stop: () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [MetricsChartComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MetricsDataService, useValue: { observe: () => observation } },
      ],
    });
    const fixture = TestBed.createComponent(MetricsChartComponent);
    fixture.componentRef.setInput('metricsConfig', { request: {} as any, getSeriesName: () => '' });
    fixture.componentRef.setInput('title', 'CPU Usage');
    await fixture.whenStable();
    await new Promise(resolve => setTimeout(resolve));
    const box = fixture.nativeElement.querySelector('[role="group"]') as HTMLElement;
    expect(box.getAttribute('aria-label')).toBe('CPU Usage');
    expect(box.getAttribute('tabindex')).toBe('0');
  });
});

// The app Metrics tab gives its charts no title, only a y axis label.
describe('MetricsChartComponent keyboard stop without a title', () => {
  it('is named by its y axis label', async () => {
    const observation = {
      metrics: signal(null).asReadonly(), fetching: signal(false).asReadonly(), error: signal(null).asReadonly(),
      refresh: async () => undefined, stop: () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [MetricsChartComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MetricsDataService, useValue: { observe: () => observation } },
      ],
    });
    const fixture = TestBed.createComponent(MetricsChartComponent);
    fixture.componentRef.setInput('metricsConfig', { request: {} as any, getSeriesName: () => '' });
    fixture.componentRef.setInput('chartConfig', { chartType: 'line', yAxisLabel: 'CPU Usage (%)' });
    await fixture.whenStable();
    expect((fixture.nativeElement.querySelector('[role="group"]') as HTMLElement).getAttribute('aria-label')).toBe('CPU Usage (%)');
  });
});

// A canvas chart has no text: a screen reader user heard the title and
// nothing else (WCAG 1.1.1). The chart is an image named by its title,
// and its numbers are a table behind a "Show data table" button.
describe('MetricsChartComponent text alternative', () => {
  it('names the chart and offers its numbers as a table', async () => {
    const metrics = signal<any>({
      query: { params: {} },
      data: {
        resultType: 'matrix',
        result: [{ metric: { instance: '0' }, values: [[1764900000, '12'], [1764900060, '15']] }],
      },
    });
    const observation = {
      metrics: metrics.asReadonly(), fetching: signal(false).asReadonly(), error: signal(null).asReadonly(),
      refresh: async () => undefined, stop: () => undefined,
    };
    TestBed.configureTestingModule({
      imports: [MetricsChartComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: MetricsDataService, useValue: { observe: () => observation } },
      ],
    });
    const fixture = TestBed.createComponent(MetricsChartComponent);
    fixture.componentRef.setInput('metricsConfig', {
      request: {} as any,
      getSeriesName: (r: any) => `Instance ${r.metric.instance}`,
      mapSeriesItemName: (t: number) => new Date(t * 1000),
    });
    fixture.componentRef.setInput('chartConfig', { chartType: 'line', yAxisLabel: 'Memory (MB)' });
    fixture.componentRef.setInput('title', 'Memory Usage');
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;

    const canvas = el.querySelector('canvas')!;
    expect(canvas.getAttribute('role')).toBe('img');
    expect(canvas.getAttribute('aria-label')).toBe('Memory Usage chart. Show data table for its numbers.');

    el.querySelector<HTMLButtonElement>('[data-test="chart-data-table-toggle"]')!.click();
    await fixture.whenStable();
    expect(el.querySelector('caption')?.textContent?.trim()).toBe('Memory Usage');
    const header = [...el.querySelectorAll('thead th')].map(c => c.textContent?.trim());
    expect(header).toEqual(['Time', 'Instance 0']);
    expect(el.querySelectorAll('tbody tr')).toHaveLength(2);
  });
});
