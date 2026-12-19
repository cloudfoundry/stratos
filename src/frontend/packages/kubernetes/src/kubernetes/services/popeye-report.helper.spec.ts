import { describe, expect, it } from 'vitest';

import { ResourceAlertLevel } from './analysis-report.types';
import { PopeyeReportHelper } from './popeye-report.helper';

// One warning on a deployment, as popeye 0.6 and popeye 0.22 write it.
const issues = {
  'demo/web': [
    { group: '__root__', gvr: 'apps/v1/deployments', level: 0, message: 'fine' },
    { group: 'web', gvr: 'containers', level: 2, message: '[POP-106] No resources requests/limits defined' },
  ],
};
const oldReport = { popeye: { sanitizers: [{ sanitizer: 'deployment', issues }, { sanitizer: 'ingress' }] } };
const newReport = {
  popeye: { sections: [{ linter: 'deployments', gvr: 'apps/v1/deployments', issues }, { linter: 'ingresses' }] },
};

function alertsOf(report: object): any {
  const analysis: Record<string, any> = { report };
  new PopeyeReportHelper(analysis).map();
  return analysis.alerts;
}

describe('PopeyeReportHelper', () => {
  it.each([['old', oldReport], ['new', newReport]])('maps the findings of an %s report to the resource', (_, report) => {
    expect(alertsOf(report)).toEqual({
      'deployment/demo/web': [{
        kind: 'deployment',
        namespace: 'demo',
        name: 'web',
        message: '[POP-106] No resources requests/limits defined',
        level: ResourceAlertLevel.Warning,
      }],
    });
  });

  // The workload views find a resource by its kind in lower case.
  it.each([
    ['pods', 'pod'],
    ['ingresses', 'ingress'],
    ['networkpolicies', 'networkpolicy'],
    ['gatewayclasses', 'gatewayclass'],
    ['horizontalpodautoscalers', 'horizontalpodautoscaler'],
    ['cluster', 'cluster'],
  ])('gives findings of %s the kind %s', (linter, kind) => {
    const alerts = alertsOf({ popeye: { sections: [{ linter, issues: { x: [{ level: 1, message: 'm' }] } }] } });
    expect(Object.keys(alerts)).toEqual([`${kind}/x`]);
  });

  it('has no alerts for a report without sections', () => {
    expect(alertsOf({ popeye: { score: 100 } })).toEqual({});
  });
});
