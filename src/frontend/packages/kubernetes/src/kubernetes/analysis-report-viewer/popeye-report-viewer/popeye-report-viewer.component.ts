import { ChangeDetectionStrategy, Component, OnInit} from '@angular/core';


import { popeyeSections } from '../../services/popeye-report.helper';
import { AnalysisReport } from '../../store/kube.types';
import { IReportViewer } from '../analysis-report-viewer.component';

interface PopeyeIssue {
  level?: number;
  message?: string;
}

interface PopeyeIssueGroup {
  name: string;
  issues: PopeyeIssue[];
}

interface PopeyeSection {
  linter: string;
  tally: { ok: number; info: number; warning: number; error: number; score: number };
  issues?: Record<string, PopeyeIssue[]>;
  hide: boolean;
  groups: PopeyeIssueGroup[];
}

interface PopeyeReport {
  popeye: {
    score: number;
    grade: string;
    sections: PopeyeSection[];
  };
}

@Component({
changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-popeye-report-viewer',
  templateUrl: './popeye-report-viewer.component.html',
  standalone: true,
  imports: []
})
export class PopeyeReportViewerComponent implements OnInit, IReportViewer {

  report!: AnalysisReport;
  processed: PopeyeReport | undefined;

  ngOnInit() {
    this.processed = this.apply(this.report);
  }

  private apply(response: AnalysisReport): PopeyeReport | undefined {
    const popeye = (response.report as { popeye?: PopeyeReport['popeye'] } | undefined)?.popeye;
    if (!popeye) {
      return undefined;
    }
    // Make the report easier to render
    const sections = popeyeSections(popeye).map((section): PopeyeSection => {
      const groups = Object.entries<PopeyeIssue[]>(section.issues ?? {})
        .filter(([, issues]) => issues.length > 0)
        .map(([name, issues]) => ({ name, issues }));
      return { ...section, groups, hide: groups.length === 0 };
    });
    return { popeye: { ...popeye, sections } };
  }
}
