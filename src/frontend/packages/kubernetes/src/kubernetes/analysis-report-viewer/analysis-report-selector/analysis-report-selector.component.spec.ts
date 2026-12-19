import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { SessionService } from '../../../../../core/src/core/session.service';
import { MDAppModule } from '../../../../../core/src/public-api';
import { TailwindSnackBarService } from '../../../../../core/src/shared/services/tailwind-snackbar.service';
import { KubeBaseGuidMock, KubernetesBaseTestModules } from '../../kubernetes.testing.module';
import { KubernetesEndpointService } from '../../services/kubernetes-endpoint.service';
import { KubernetesAnalysisService } from '../../services/kubernetes.analysis.service';
import { AnalysisReportSelectorComponent } from './analysis-report-selector.component';

describe('AnalysisReportSelectorComponent', () => {
  let component: AnalysisReportSelectorComponent;
  let fixture: ComponentFixture<AnalysisReportSelectorComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        KubernetesBaseTestModules,
        MDAppModule,
        AnalysisReportSelectorComponent,
      ],
      providers: [
        KubernetesAnalysisService,
        KubernetesEndpointService,
        KubeBaseGuidMock,
        provideZonelessChangeDetection(),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              params: { endpointId: 'test' },
              queryParams: {}
            }
          }
        }
      ]
    }).compileComponents();
  });

  beforeEach(async () => {
    fixture = TestBed.createComponent(AnalysisReportSelectorComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('endpoint', 'kube-guid');
    fixture.componentRef.setInput('path', '/pods');
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('AnalysisReportSelectorComponent refresh', () => {
  it('lists a report that finished after the page opened', async () => {
    const created = new Date().toISOString();
    const get = vi.fn()
      .mockReturnValueOnce(of([{ id: '1', type: 'popeye', created }]))
      .mockReturnValue(of([{ id: '2', type: 'kubescore', created }, { id: '1', type: 'popeye', created }]));
    await TestBed.configureTestingModule({
      imports: [AnalysisReportSelectorComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: SessionService, useValue: { sessionData: signal({ plugins: { analysis: true } }) } },
        { provide: KubernetesEndpointService, useValue: { kubeGuid: 'kube-1' } },
        { provide: ActivatedRoute, useValue: { snapshot: { params: {} } } },
        { provide: HttpClient, useValue: { get } },
        { provide: TailwindSnackBarService, useValue: {} },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(AnalysisReportSelectorComponent);
    fixture.componentRef.setInput('endpoint', 'kube-1');
    fixture.componentRef.setInput('path', 'demo');
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const click = async (text: string) => {
      [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))?.click();
      await fixture.whenStable();
    };

    await click('Overlay');
    expect(host.textContent).not.toContain('Kubescore');
    await click('Refresh');
    await click('Overlay');
    expect(get).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Kubescore');
  });
});
