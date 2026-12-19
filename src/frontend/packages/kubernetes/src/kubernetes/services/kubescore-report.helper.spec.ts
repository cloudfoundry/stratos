import { describe, expect, it } from 'vitest';

import { ResourceAlertLevel } from './analysis-report.types';
import { KubeScoreReportHelper, kubeScoreFindings } from './kubescore-report.helper';

// One failed, one skipped and one passed check on a deployment, and an object
// with nothing wrong, as `--output-version` v1 and v2 write them.
const oldReport = {
  'Deployment/apps/v1/demo/web': {
    TypeMeta: { kind: 'Deployment', apiVersion: 'apps/v1' },
    ObjectMeta: { name: 'web', namespace: 'demo' },
    Checks: [
      { Check: { Name: 'Container Resources' }, Grade: 1, Skipped: false, Comments: [{ Path: 'pause', Summary: 'CPU limit is not set' }] },
      { Check: { Name: 'Pod Probes' }, Grade: 1, Skipped: true, Comments: [{ Summary: 'Skipped' }] },
      { Check: { Name: 'Stable version' }, Grade: 10, Skipped: false, Comments: null },
    ],
  },
  'Service/v1/demo/web': {
    TypeMeta: { kind: 'Service', apiVersion: 'v1' },
    ObjectMeta: { name: 'web', namespace: 'demo' },
    Checks: null,
  },
};
const newReport = [
  { object_name: 'Service/v1/demo/web', type_meta: { kind: 'Service' }, object_meta: { name: 'web', namespace: 'demo' }, checks: null },
  {
    object_name: 'Deployment/apps/v1/demo/web',
    type_meta: { kind: 'Deployment', apiVersion: 'apps/v1' },
    object_meta: { name: 'web', namespace: 'demo' },
    checks: [
      { check: { name: 'Container Resources' }, grade: 1, skipped: false, comments: [{ path: 'pause', summary: 'CPU limit is not set' }] },
      { check: { name: 'Pod Probes' }, grade: 1, skipped: true, comments: [{ summary: 'Skipped' }] },
      { check: { name: 'Stable version' }, grade: 10, skipped: false, comments: null },
    ],
  },
];

describe('kube-score reports', () => {
  it.each([['old', oldReport], ['new', newReport]])('finds the failed checks of an %s report', (_, report) => {
    expect(kubeScoreFindings(report)).toEqual([{
      name: 'Deployment/apps/v1/demo/web',
      kind: 'Deployment',
      objectMeta: { name: 'web', namespace: 'demo' },
      checks: [{ name: 'Container Resources', grade: 1, comments: ['CPU limit is not set'] }],
    }]);
  });

  it.each([['old', oldReport], ['new', newReport]])('maps the findings of an %s report to the resource', (_, report) => {
    const analysis: Record<string, any> = { report };
    new KubeScoreReportHelper(analysis).map();
    expect(analysis.alerts).toEqual({
      'deployment/demo/web': [{
        kind: 'deployment',
        namespace: 'demo',
        name: 'web',
        message: 'CPU limit is not set',
        level: ResourceAlertLevel.Error,
      }],
    });
  });

  // kube-score writes the objects of a new report in a different order each time.
  it('sorts the objects by name', () => {
    const checks = [{ check: { name: 'c' }, grade: 5 }];
    const report = ['b', 'c', 'a'].map(object_name => ({ object_name, checks }));
    expect(kubeScoreFindings(report).map(o => o.name)).toEqual(['a', 'b', 'c']);
  });

  it.each([[null], [undefined], [{}], [[]]])('finds nothing in %j', report => {
    expect(kubeScoreFindings(report)).toEqual([]);
  });
});
