import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NgTemplateOutlet } from '@angular/common';
import { By } from '@angular/platform-browser';
import { Component, contentChild, input, output, provideZonelessChangeDetection, TemplateRef } from '@angular/core';
import { of, Subject } from 'rxjs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GraphComponent } from '@swimlane/ngx-graph';
import { SidePanelService } from '@stratosui/core';

import { HelmReleaseProviders, KubernetesBaseTestModules, KubeBaseGuidMock } from '../../../../kubernetes.testing.module';
import { KubernetesEndpointService } from '../../../../services/kubernetes-endpoint.service';
import { KubernetesAnalysisService } from '../../../../services/kubernetes.analysis.service';
import { AnalysisReportSelectorComponent } from '../../../../analysis-report-viewer/analysis-report-selector/analysis-report-selector.component';
import { AnalysisReportViewerComponent } from '../../../../analysis-report-viewer/analysis-report-viewer.component';
import { HelmReleaseSocketService } from '../../helm-release-tab-base/helm-release-socket-service';
import { HelmReleaseDataService } from '../../helm-release-data.service';
import { HelmReleaseGraph } from '../../../workload.types';
import { AnalysisReport } from '../../../../store/kube.types';
import { HelmReleaseResourceGraphComponent } from './helm-release-resource-graph.component';

// ngx-graph's real GraphComponent needs a browser layout engine; the tests
// here cover this component's own rendering, so a stub stands in for it.
@Component({
  selector: 'ngx-graph', standalone: true, imports: [NgTemplateOutlet],
  template: `<svg>@for (n of nodes(); track n.id) {
    <ng-container [ngTemplateOutlet]="nodeTemplate()!" [ngTemplateOutletContext]="{ $implicit: sized(n) }" /> }</svg>`,
})
class StubGraphComponent {
  nodeTemplate = contentChild<TemplateRef<unknown>>('nodeTemplate');
  sized = (n: object) => ({ ...n, dimension: { width: 1, height: 1 } });
  zoom = vi.fn();
  panToNodeId = vi.fn();
  nodes = input<{ id: string }[]>();
  links = input<unknown[]>();
  layout = input<unknown>();
  enableDrag = input<boolean>();
  update$ = input<unknown>();
  zoomToFit$ = input<unknown>();
  drawComplete = output<void>();
}

describe('HelmReleaseResourceGraphComponent', () => {
  let component: HelmReleaseResourceGraphComponent;
  let fixture: ComponentFixture<HelmReleaseResourceGraphComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        KubernetesBaseTestModules,
        GraphComponent,

        HelmReleaseResourceGraphComponent,
        AnalysisReportSelectorComponent,
        AnalysisReportViewerComponent,
      ],
      providers: [
        ...HelmReleaseProviders,
        SidePanelService,
        KubernetesAnalysisService,
        KubernetesEndpointService,
        HelmReleaseSocketService,
        KubeBaseGuidMock,

        provideZonelessChangeDetection(),
      ]
    }).overrideComponent(HelmReleaseResourceGraphComponent, {
      remove: { imports: [GraphComponent] },
      add: { imports: [StubGraphComponent] },
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(HelmReleaseResourceGraphComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // Regression: the graph arrives over the release socket, which writes into
  // HelmReleaseDataService. Under zoneless OnPush the view only re-renders
  // for signal reads, so this goes red if nodes/links become plain fields.
  it('renders the graph once the socket-fed signal delivers nodes', async () => {
    const guid = (component as unknown as { helper: { guid: string } }).helper.guid;
    const graph = {
      endpointId: 'kube', releaseTitle: 'rel',
      nodes: {
        a: { id: 'a', label: 'web', data: { kind: 'Deployment', status: 'ok', metadata: { name: 'web', namespace: 'ns' } } },
        b: { id: 'b', label: 'web-1', data: { kind: 'Pod', status: 'ok', metadata: { name: 'web-1', namespace: 'ns' } } },
      },
      links: { ab: { id: 'ab', source: 'a', target: 'b' } },
    } as unknown as HelmReleaseGraph;

    expect(fixture.nativeElement.querySelector('ngx-graph')).toBeNull();
    TestBed.inject(HelmReleaseDataService).setGraph(guid, graph);
    await fixture.whenStable();

    expect(component.nodes().length).toBe(2);
    expect(fixture.nativeElement.querySelector('ngx-graph')).not.toBeNull();
  });

  // Regression: ngx-graph redraws on every [update$] emission. A later socket
  // update (a resource changed status) has to reach it, not only the first.
  it('asks the graph to redraw on every socket update, not just the first', async () => {
    const guid = (component as unknown as { helper: { guid: string } }).helper.guid;
    const graphOf = (status: string) => ({
      endpointId: 'kube', releaseTitle: 'rel',
      nodes: { a: { id: 'a', label: 'web', data: { kind: 'Deployment', status, metadata: { name: 'web', namespace: 'ns' } } } },
      links: {},
    } as unknown as HelmReleaseGraph);
    let redraws = 0;
    component.update$.subscribe(() => redraws++);
    const data = TestBed.inject(HelmReleaseDataService);

    data.setGraph(guid, graphOf('ok'));
    await fixture.whenStable();
    const afterFirst = redraws;
    data.setGraph(guid, graphOf('error'));
    await fixture.whenStable();

    expect(redraws).toBe(afterFirst + 1);
  });

  // WCAG 2.1.1, 4.1.2, 1.4.1: a box of the graph was for a mouse only, had
  // no name, and only its color told how the resource is.
  it('lets the keyboard reach, read and open each resource', async () => {
    const guid = (component as unknown as { helper: { guid: string } }).helper.guid;
    TestBed.inject(HelmReleaseDataService).setGraph(guid, {
      endpointId: 'kube', releaseTitle: 'rel',
      nodes: {
        a: { id: 'a', label: 'web', data: { kind: 'Deployment', status: 'ok', metadata: { name: 'web', namespace: 'ns' } } },
        b: { id: 'b', label: 'web-1', data: { kind: 'Pod', status: 'error', metadata: { name: 'web-1', namespace: 'ns' } } },
      },
      links: {},
    } as unknown as HelmReleaseGraph);
    await fixture.whenStable();
    const show = vi.spyOn(TestBed.inject(SidePanelService), 'show').mockImplementation(() => undefined as never);
    const graph = fixture.debugElement.query(By.directive(StubGraphComponent)).componentInstance as StubGraphComponent;
    const boxes = Array.from(fixture.nativeElement.querySelectorAll('ngx-graph [role="button"][tabindex="0"]')) as SVGElement[];

    expect(boxes.map(b => b.getAttribute('aria-label'))).toEqual(['web Deployment: OK', 'web-1 Pod: Error']);
    expect(boxes.map(b => b.textContent!.includes('Error'))).toEqual([false, true]);

    boxes[1].dispatchEvent(new FocusEvent('focus'));
    expect(graph.panToNodeId).toHaveBeenLastCalledWith('b');
    boxes[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    boxes[1].dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(show).toHaveBeenCalledTimes(2);

    component.zoom(1.5);
    expect(graph.zoom).toHaveBeenCalledWith(1.5);
    expect(graph.panToNodeId).toHaveBeenLastCalledWith('b');
  });

  describe('analysis report', () => {
    const alert = { kind: 'deployment', name: 'web', level: 2, message: 'no limits' };
    const report = { id: 'r1', alerts: { 'ns/web': [alert] } } as unknown as AnalysisReport;
    const alertsOf = (id: string) => component.nodes().find(n => n.id === id)?.data.alerts;

    async function showGraph() {
      const guid = (component as unknown as { helper: { guid: string } }).helper.guid;
      TestBed.inject(HelmReleaseDataService).setGraph(guid, {
        endpointId: 'kube', releaseTitle: 'rel',
        nodes: {
          a: { id: 'a', label: 'web', data: { kind: 'Deployment', status: 'ok', metadata: { name: 'web', namespace: 'ns' } } },
          b: { id: 'b', label: 'web-1', data: { kind: 'Pod', status: 'ok', metadata: { name: 'web-1', namespace: 'ns' } } },
        },
        links: {},
      } as unknown as HelmReleaseGraph);
      await fixture.whenStable();
    }

    it('marks the nodes the report has alerts for, and clears them again', async () => {
      await showGraph();
      expect(alertsOf('a')).toBeNull();
      vi.spyOn(component.analyzerService, 'getByID').mockReturnValue(of(report));

      component.analysisChanged({ id: 'r1' });
      await fixture.whenStable();
      expect(alertsOf('a')).toEqual([alert]);
      expect(alertsOf('b')).toBeNull();

      component.analysisChanged(null);
      await fixture.whenStable();
      expect(alertsOf('a')).toBeNull();
    });

    it('keeps the report the user picked last when the first answers late', async () => {
      await showGraph();
      const first = new Subject<AnalysisReport>();
      const second = new Subject<AnalysisReport>();
      const pick = (id: string) => ({ id, alerts: { 'ns/web': [{ ...alert, message: id }] } }) as unknown as AnalysisReport;
      vi.spyOn(component.analyzerService, 'getByID').mockImplementation(
        (_ep: string, id: string) => (id === 'r1' ? first : second) as never);

      component.analysisChanged({ id: 'r1' });
      component.analysisChanged({ id: 'r2' });
      second.next(pick('r2'));
      first.next(pick('r1'));
      await fixture.whenStable();

      expect(alertsOf('a')?.[0].message).toBe('r2');
    });

    it('passes the current report to the resource preview', async () => {
      await showGraph();
      const show = vi.spyOn(TestBed.inject(SidePanelService), 'show').mockImplementation(() => undefined as never);
      vi.spyOn(component.analyzerService, 'getByID').mockReturnValue(of(report));
      component.analysisChanged({ id: 'r1' });
      await fixture.whenStable();

      component.onNodeClick(component.nodes()[0]);

      expect(show).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ analysis: report }));
    });
  });
});
