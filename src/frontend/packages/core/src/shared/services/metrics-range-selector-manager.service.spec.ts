import { TestBed } from '@angular/core/testing';
import { ApplicationRef, provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MetricQueryConfig, MetricQueryType, MetricsRequest } from '@stratosui/store';

import { DashboardDataService } from '../../core/dashboard-data.service';
import { MetricsRangeSelectorManagerService } from './metrics-range-selector-manager.service';
import { MetricsRangeSelectorService } from './metrics-range-selector.service';

// Returns the numeric start or end query param; throws when it is missing
// or not a number, so the arithmetic below runs on real values.
function numericParam(request: MetricsRequest, key: 'start' | 'end'): number {
  const value = request.query.params?.[key];
  if (typeof value !== 'number') {
    throw new Error(`query param ${key} is ${String(value)}, expected a number`);
  }
  return value;
}

describe('MetricsRangeSelectorManagerService', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MetricsRangeSelectorManagerService,
        MetricsRangeSelectorService,
        provideZonelessChangeDetection(),
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should be created', () => {
    const service = TestBed.inject(MetricsRangeSelectorManagerService);
    expect(service).toBeTruthy();
  });

  it('re-requests a moving window and ticks the app on every poll', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-22T12:00:00Z'));
    const manager = TestBed.inject(MetricsRangeSelectorManagerService);
    const tick = vi.spyOn(TestBed.inject(ApplicationRef), 'tick').mockImplementation(() => undefined);
    const requests: MetricsRequest[] = [];
    manager.request$.subscribe(request => requests.push(request));

    manager.init({
      endpointGuid: 'e1',
      url: '/pp/v1/metrics/test',
      query: new MetricQueryConfig('up'),
      queryType: MetricQueryType.QUERY,
      windowValue: '1:hour',
    });
    // Choosing the window commits the first request at once.
    expect(requests.length).toBe(1);
    expect(tick).not.toHaveBeenCalled();

    vi.advanceTimersByTime(manager.pollInterval * 2);

    expect(requests.length).toBe(3);
    expect(tick).toHaveBeenCalledTimes(2);
    const ends = requests.map(request => numericParam(request, 'end'));
    expect(ends[1] - ends[0]).toBe(manager.pollInterval / 1000);
    expect(ends[2] - ends[1]).toBe(manager.pollInterval / 1000);
    for (const request of requests) {
      expect(request.windowValue).toBe('1:hour');
      expect(numericParam(request, 'end') - numericParam(request, 'start')).toBe(60 * 60);
    }
  });

  // SC 2.2.2: the profile's switch stops what updates on its own.
  it('does not poll while polling is off in the profile, and goes on once it is on', () => {
    vi.useFakeTimers();
    const manager = TestBed.inject(MetricsRangeSelectorManagerService);
    const dashboard = TestBed.inject(DashboardDataService);
    const tick = vi.spyOn(TestBed.inject(ApplicationRef), 'tick').mockImplementation(() => undefined);
    const requests = vi.fn();
    manager.request$.subscribe(requests);
    dashboard.setPollingEnabled(false);
    manager.init({
      endpointGuid: 'e1',
      url: '/pp/v1/metrics/test',
      query: new MetricQueryConfig('up'),
      queryType: MetricQueryType.QUERY,
      windowValue: '1:hour',
    });
    vi.advanceTimersByTime(manager.pollInterval * 3);
    // The chart is still read once, for the page to have something to show.
    expect(requests).toHaveBeenCalledTimes(1);
    expect(tick).not.toHaveBeenCalled();

    dashboard.setPollingEnabled(true);
    vi.advanceTimersByTime(manager.pollInterval);
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it('stops polling when a custom range replaces the window', () => {
    vi.useFakeTimers();
    const manager = TestBed.inject(MetricsRangeSelectorManagerService);
    const tick = vi.spyOn(TestBed.inject(ApplicationRef), 'tick').mockImplementation(() => undefined);
    const requests = vi.fn();
    manager.request$.subscribe(requests);
    manager.init({
      endpointGuid: 'e1',
      url: '/pp/v1/metrics/test',
      query: new MetricQueryConfig('up'),
      queryType: MetricQueryType.QUERY,
      windowValue: '1:hour',
    });

    manager.selectedTimeRange = manager.times.find(time => !time.value)!;
    requests.mockClear();
    vi.advanceTimersByTime(manager.pollInterval * 3);

    expect(requests).not.toHaveBeenCalled();
    expect(tick).not.toHaveBeenCalled();
  });
});
