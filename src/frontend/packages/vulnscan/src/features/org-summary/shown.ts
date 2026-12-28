// What the org summaries show. The page around them keeps it, in its
// address; the summaries do not know where:
//
//   cf=, without_cf=, org=, without_org=, severity=, droplets=   as in ../vulnerabilities/filters.ts
//   view=cve          absent for the orgs
//   cve=<ID>          only the orgs that have it; not with view=cve
//   orgs=all          also the orgs without a vulnerability
//   show=statistics   absent for the rows
import { Params } from '@angular/router';
import { EVERY, Filters } from '@stratosui/vulnscan-core';

import { filterParams, readFilters } from '../vulnerabilities/filters';

export type OrgViewKind = 'org' | 'cve';

export interface Shown {
  filters: Filters;
  view: OrgViewKind;
  /** Only the orgs with this vulnerability; empty for all. */
  vuln: string;
  /** Also the orgs without a vulnerability of the severities chosen. */
  everyOrg: boolean;
  statistics: boolean;
}

/** An ID as the vulnerability databases write them: nothing else of a link is shown. */
const ID = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,63}$/;

export function readShown(all: (key: string) => string[]): Shown {
  const view = all('view')[0] === 'cve' ? 'cve' : 'org';
  const vuln = all('cve')[0] ?? '';
  return {
    filters: { ...readFilters(all), spaces: EVERY, apps: EVERY },
    view,
    vuln: view === 'org' && ID.test(vuln) ? vuln : '',
    everyOrg: all('orgs')[0] === 'all',
    statistics: all('show')[0] === 'statistics',
  };
}

export function shownParams({ filters, view, vuln, everyOrg, statistics }: Shown): Params {
  return {
    ...filterParams(filters),
    view: view === 'org' ? null : view,
    cve: view === 'org' && vuln ? vuln : null,
    orgs: everyOrg ? 'all' : null,
    show: statistics ? 'statistics' : null,
  };
}
