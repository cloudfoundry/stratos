import { HttpClient } from '@angular/common/http';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import {  NO_ERRORS_SCHEMA, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { ActivatedRoute } from '@angular/router';

import { createBasicStoreModule } from '@stratosui/store/testing';
import { ChartsService } from '../shared/services/charts.service';
import { ConfigService } from '../shared/services/config.service';
import { ChartItemComponent } from './chart-item.component';


describe('Component: ChartItem', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        HttpClientTestingModule,
        createBasicStoreModule(),
        ChartItemComponent,
      ],
      providers: [
        HttpClient,
        ConfigService,
        ChartsService,
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: {
              },
              queryParams: {}
            },
          }
        }
      ],
      schemas: [NO_ERRORS_SCHEMA]
    }).compileComponents();
  });

  it('should create an instance', () => {
    const component = TestBed.createComponent(ChartItemComponent);
    expect(component).toBeTruthy();
  });

  // A link inside a link is two Tab stops for one thing (WCAG 4.1.2).
  it('has one link, with the heading in it', async () => {
    const fixture = TestBed.createComponent(ChartItemComponent);
    fixture.componentRef.setInput('chart', {
      attributes: { name: 'traefik', repo: { name: 'charts' }, description: '', icon: '' },
      relationships: { latestChartVersion: { data: { app_version: '1.2' } } },
    });
    await fixture.whenStable();
    const links = fixture.nativeElement.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].querySelector('h2').textContent.trim()).toBe('charts/traefik');
  });
});
