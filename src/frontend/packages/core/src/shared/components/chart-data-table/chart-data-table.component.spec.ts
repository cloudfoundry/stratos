import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach } from 'vitest';

import { ChartDataTableComponent } from './chart-data-table.component';

describe('ChartDataTableComponent', () => {
  let fixture: ComponentFixture<ChartDataTableComponent>;
  const root = () => fixture.nativeElement as HTMLElement;
  const toggle = () => root().querySelector<HTMLButtonElement>('[data-test="chart-data-table-toggle"]')!;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [ChartDataTableComponent],
    });
    fixture = TestBed.createComponent(ChartDataTableComponent);
    fixture.componentRef.setInput('caption', 'Memory usage');
    fixture.componentRef.setInput('unit', 'MB');
    fixture.componentRef.setInput('data', {
      labels: ['10:00:00', '10:01:00'],
      datasets: [
        { label: 'Instance 0', data: [12.345, null] },
        { label: '', data: [7, 8] },
      ],
    });
    await fixture.whenStable();
  });

  it('starts closed, with a button that says so', () => {
    expect(toggle().textContent?.trim()).toBe('Show data table');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(root().querySelector('table')).toBeNull();
  });

  it('shows one row per time and one column per series', async () => {
    toggle().click();
    await fixture.whenStable();
    expect(toggle().textContent?.trim()).toBe('Hide data table');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    const box = root().querySelector('[data-test="chart-data-table"]')!;
    expect(toggle().getAttribute('aria-controls')).toBe(box.id);
    expect(box.getAttribute('role')).toBe('region');
    expect(box.getAttribute('aria-label')).toBe('Memory usage data');
    expect(box.getAttribute('tabindex')).toBe('0');

    const cells = (sel: string) => [...root().querySelectorAll(sel)].map(c => c.textContent?.trim());
    expect(root().querySelector('caption')?.textContent?.trim()).toBe('Memory usage');
    expect(cells('thead th')).toEqual(['Time', 'Instance 0', 'Series 2']);
    expect(cells('tbody tr:first-child > *')).toEqual(['10:00:00', '12.35 MB', '7 MB']);
    // A gap in a series is a dash, not "0".
    expect(cells('tbody tr:last-child > *')).toEqual(['10:01:00', '—', '8 MB']);
    expect(root().querySelectorAll('tbody th[scope="row"]')).toHaveLength(2);
  });

  it('closes again', async () => {
    toggle().click();
    await fixture.whenStable();
    toggle().click();
    await fixture.whenStable();
    expect(root().querySelector('table')).toBeNull();
  });
});
