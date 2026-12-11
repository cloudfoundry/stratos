import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA, provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { RingChartComponent } from './ring-chart.component';
import { BaseChartDirective } from 'ng2-charts';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';

describe('RingChartComponent', () => {
  let component: RingChartComponent;
  let fixture: ComponentFixture<RingChartComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
      imports: [
        NoopAnimationsModule,
        BaseChartDirective,
        RingChartComponent,
      ]
    });
      TestBed.compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(RingChartComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // The legend beside the ring says its numbers as text; the drawing only
  // repeats them, so a screen reader skips it rather than meet an empty
  // image.
  it('hides the drawing, which only repeats the text beside it', () => {
    expect(fixture.nativeElement.querySelector('canvas').getAttribute('aria-hidden')).toBe('true');
  });

});

// Without the drawing: there is no canvas to draw on here.
describe('RingChartComponent legend', () => {
  let component: RingChartComponent;
  let fixture: ComponentFixture<RingChartComponent>;

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [RingChartComponent], providers: [provideZonelessChangeDetection()] });
    TestBed.overrideComponent(RingChartComponent, { set: { imports: [], schemas: [NO_ERRORS_SCHEMA] } });
    fixture = TestBed.createComponent(RingChartComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  const legend = () => [...fixture.nativeElement.querySelectorAll('li')] as HTMLElement[];

  // The data comes sorted by name, the colors in the caller's own order.
  it('gives a value the color of its own name, and gray to one without', async () => {
    fixture.componentRef.setInput('customColors', [{ name: 'Ready', value: 'green' }, { name: 'Not Ready', value: 'red' }]);
    fixture.componentRef.setInput('data', [{ name: 'Not Ready', value: 0 }, { name: 'Odd', value: 2 }, { name: 'Ready', value: 1 }]);
    await fixture.whenStable();
    expect(component.chartData().datasets[0].backgroundColor).toEqual(['red', '#808080', 'green']);
    expect(legend().map(item => item.querySelector<HTMLElement>('.legend-color')?.style.backgroundColor))
      .toEqual(['red', '#808080', 'green']);
  });

  it('lists its values, and none of them is a button', async () => {
    fixture.componentRef.setInput('data', [{ name: 'Running', value: 1 }]);
    await fixture.whenStable();
    expect(legend().map(item => [...item.querySelectorAll('span')].map(part => part.textContent))).toEqual([['', 'Running', '1']]);
    expect(fixture.nativeElement.querySelector('[role=button], [tabindex]')).toBeNull();
  });
});
