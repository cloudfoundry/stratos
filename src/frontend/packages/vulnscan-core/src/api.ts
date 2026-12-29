// The scanner API's schemas under their names in the spec, from the types
// generated from openapi/vulnscan-v1.yaml (`bun run vulnscan:gen`).
import type { components } from './api.gen';

type Schemas = components['schemas'];

export type Access = Schemas['Access'];
export type App = Schemas['App'];
export type AppCounts = Schemas['AppCounts'];
export type Buildpack = Schemas['Buildpack'];
export type CVE = Schemas['CVE'];
export type History = Schemas['History'];
export type OrgSummaries = Schemas['OrgSummaries'];
export type OrgSummary = Schemas['OrgSummary'];
export type Package = Schemas['Package'];
export type QueryBody = Schemas['QueryBody'];
export type Row = Schemas['Row'];
export type Severity = Schemas['Severity'];

// Answers, named for what they hold.
/** A scanner before v0.1.0-alpha.5 does not give the last two. */
export type Summary = Omit<Schemas['SummaryResponse'], 'apps_total' | 'instances'> & Partial<Pick<Schemas['SummaryResponse'], 'apps_total' | 'instances'>>;
export type UnreadPrograms = Schemas['UnreadPrograms'];
export type Status = Schemas['StatusResponse'];
export type CoverageReport = Schemas['CoverageResponse'];
export type FindingsPage = Schemas['FindingsResponse'];
