import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { RouterTestingModule } from '@angular/router/testing';

import { PanelComponent } from '../../panel/panel.component';
import { MockChartService } from '../../shared/services/chart.service.mock';
import { ChartsService } from '../../shared/services/charts.service';
import { ChartDetailsVersionsComponent } from './chart-details-versions.component';

describe('ChartDetailsVersionsComponent', () => {
  let component: ChartDetailsVersionsComponent;
  let fixture: ComponentFixture<ChartDetailsVersionsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        RouterTestingModule,
        ChartDetailsVersionsComponent,
        PanelComponent,
      ],
      providers: [
        { provide: ChartsService, useValue: new MockChartService() },
        provideZonelessChangeDetection(),
      ]
    }).compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(ChartDetailsVersionsComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('currentVersion', { attributes: { version: '1.0.0' } });
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('has a button that shows the other versions', async () => {
    const version = (v: string) => ({ id: v, attributes: { version: v, created: '2026-01-01T00:00:00Z' }, relationships: { chart: { data: { name: 'c', repo: { name: 'r' } } } } });
    fixture.componentRef.setInput('versions', ['6', '5', '4', '3', '2', '1', '0'].map(version));
    await fixture.whenStable();
    const links = () => fixture.nativeElement.querySelectorAll('a').length;
    const before = links();
    (fixture.nativeElement.querySelector('button') as HTMLElement).click();
    await fixture.whenStable();
    expect(links()).toBeGreaterThan(before);
  });
});
