import { ResourceAlert, ResourceAlertLevel, ResourceAlertMap } from './analysis-report.types';

// An object of a kube-score report and its failed checks.
export interface KubeScoreFinding {
  name: string;
  kind: string;
  objectMeta: { name?: string; namespace?: string };
  // Grades: 1 critical, 5 warning, 7 almost OK. 10 is OK and not listed.
  checks: { name: string; grade: number; comments: string[] }[];
}

// The objects of a report that failed a check, by name. kube-score now writes
// a list in no fixed order with lower-case names (`--output-version v2`). It
// once wrote a map with upper-case names, and a saved report can have either.
export function kubeScoreFindings(report: any): KubeScoreFinding[] {
  const objects: any[] = Array.isArray(report)
    ? report
    : Object.entries<any>(report ?? {}).map(([object_name, o]) => ({
      object_name,
      type_meta: o.TypeMeta,
      object_meta: o.ObjectMeta,
      checks: o.Checks?.map((c: any) => ({
        check: { name: c.Check?.Name },
        grade: c.Grade,
        skipped: c.Skipped,
        comments: c.Comments?.map((comment: any) => ({ summary: comment.Summary })),
      })),
    }));
  return objects
    .map(o => ({
      name: o.object_name,
      kind: o.type_meta?.kind ?? '',
      objectMeta: o.object_meta ?? {},
      checks: (o.checks ?? [])
        .filter((c: any) => c.grade !== 10 && !c.skipped)
        .map((c: any) => ({
          name: c.check?.name,
          grade: c.grade,
          comments: (c.comments ?? []).map((comment: any) => comment.summary),
        })),
    }))
    .filter(o => o.checks.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export class KubeScoreReportHelper {

  constructor(public report: Record<string, any>) {}

  public map(): void {
    if (!this.report.report) {
      return;
    }

    // Go through the report and re-map
    const result = {} as ResourceAlertMap;

    kubeScoreFindings(this.report.report).forEach(({ kind, objectMeta, checks }) => {
      const { name, namespace } = objectMeta;
      const id = `${kind.toLowerCase()}/${namespace}/${name}`;
      // Add an alert for each comment
      checks.forEach(check => check.comments.forEach(message => {
        (result[id] ??= []).push({
          kind: kind.toLowerCase(),
          namespace,
          name,
          message,
          level: this.convertMessageLevel(check.grade)
        } as ResourceAlert);
      }));
    });
    this.report.alerts = result;
  }
  private convertMessageLevel(level: number): ResourceAlertLevel {
    switch (level) {
      case 10:
        return ResourceAlertLevel.OK;
      case 7:
        return ResourceAlertLevel.Info;
      case 5:
        return ResourceAlertLevel.Warning;
      case 1:
        return ResourceAlertLevel.Error;
      default:
        return ResourceAlertLevel.Unknown;
    }
  }
}
