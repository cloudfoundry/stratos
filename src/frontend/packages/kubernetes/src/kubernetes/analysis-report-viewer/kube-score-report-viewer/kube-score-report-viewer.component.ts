import { ChangeDetectionStrategy, Component, OnInit} from '@angular/core';

import { KubeScoreFinding, kubeScoreFindings } from '../../services/kubescore-report.helper';
import { AnalysisReport } from '../../store/kube.types';
import { IReportViewer } from '../analysis-report-viewer.component';

@Component({
changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-kube-score-report-viewer',
  templateUrl: './kube-score-report-viewer.component.html',
  standalone: true
})
export class KubeScoreReportViewerComponent implements OnInit, IReportViewer {

  report!: AnalysisReport;
  processed: KubeScoreFinding[] = [];

  ngOnInit() {
    this.processed = kubeScoreFindings(this.report?.report);
  }
}
