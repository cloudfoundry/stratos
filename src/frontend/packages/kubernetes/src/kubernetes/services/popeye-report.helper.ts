import { ResourceAlert, ResourceAlertLevel, ResourceAlertMap } from './analysis-report.types';

// The sections of a report. popeye once called them `sanitizers`, each with a
// `sanitizer` name, and a saved report can have either.
export function popeyeSections(popeye: any): any[] {
  return (popeye?.sections ?? popeye?.sanitizers ?? []).map((s: any) => ({ ...s, linter: s.linter ?? s.sanitizer }));
}

// A section was named after the resource's kind (ingress, networkpolicy) and
// is now named after its plural.
function sectionKind(section: any): string {
  return section.sanitizer ?? section.linter.replace(/ies$/, 'y').replace(/sses$/, 'ss').replace(/([^s])s$/, '$1');
}

export class PopeyeReportHelper {

  constructor(public report: Record<string, any>) { }

  // Map the report to the alert format
  public map(): void {
    if (!this.report.report || !this.report.report.popeye) {
      return;
    }

    const popeye: any = this.report.report.popeye;
    // Go through the report and re-map
    const result = {} as ResourceAlertMap;
    popeyeSections(popeye).forEach((s: any) => {
      // We just care about issues
      const resourceType = sectionKind(s);
      if (s.issues) {
        Object.keys(s.issues).forEach((resourcePath: string) => {
          const issues: any[] = s.issues[resourcePath];
          issues.forEach((issue: any) => {
            // Level must be greater than 0 (OK)
            if (issue.level > 0) {
              let namespace;
              let name;
              if (resourcePath.indexOf('/') !== -1) {
                // Has a namespace
                namespace = resourcePath.split('/')[0];
                name = resourcePath.split('/')[1];
              } else {
                name = resourcePath;
                namespace = '';
              }
              const alert = {
                kind: resourceType,
                namespace,
                name,
                message: issue.message,
                level: this.convertMessageLevel(issue.level)
              } as ResourceAlert;
              const id = `${resourceType}/${resourcePath}`;
              if (!result[id]) {
                result[id] = [] as ResourceAlert[];
              }
              result[id].push(alert);
            }
          });
        });
      }
    });

    this.report.alerts = result;
  }
  private convertMessageLevel(level: number): ResourceAlertLevel {
    switch (level) {
      case 0:
        return ResourceAlertLevel.OK;
      case 1:
        return ResourceAlertLevel.Info;
      case 2:
        return ResourceAlertLevel.Warning;
      case 3:
        return ResourceAlertLevel.Error;
      default:
        return ResourceAlertLevel.Unknown;
    }
  }
}
