import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

import { MDAppModule } from '../../../../../core/src/public-api';
import { KubeBaseGuidMock, KubernetesBaseTestModules } from '../../kubernetes.testing.module';
import { KubernetesEndpointService } from '../../services/kubernetes-endpoint.service';
import { KubernetesAnalysisService } from '../../services/kubernetes.analysis.service';
import { KubeScoreReportViewerComponent } from './kube-score-report-viewer.component';

describe('KubeScoreReportViewerComponent', () => {
  let component: KubeScoreReportViewerComponent;
  let fixture: ComponentFixture<KubeScoreReportViewerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        KubernetesBaseTestModules,
        MDAppModule,
        KubeScoreReportViewerComponent,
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

  beforeEach(() => {
    fixture = TestBed.createComponent(KubeScoreReportViewerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows each object with its failed checks', () => {
    fixture = TestBed.createComponent(KubeScoreReportViewerComponent);
    fixture.componentInstance.report = {
      report: [{
        object_name: 'Deployment/apps/v1/demo/web',
        checks: [
          { check: { name: 'Container Resources' }, grade: 1, comments: [{ summary: 'CPU limit is not set' }] },
          { check: { name: 'Stable version' }, grade: 10 },
        ],
      }],
    } as unknown as typeof component.report;
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.textContent).toContain('Deployment/apps/v1/demo/web');
    expect(host.textContent).toContain('Container Resources');
    expect(host.textContent).toContain('CPU limit is not set');
    expect(host.textContent).not.toContain('Stable version');
    expect(host.querySelector('[aria-label="Error"]')).not.toBeNull();
  });
});
