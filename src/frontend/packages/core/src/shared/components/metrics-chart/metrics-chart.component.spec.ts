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
