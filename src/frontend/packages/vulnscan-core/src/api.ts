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
export type Package = Schemas['Package'];
export type QueryBody = Schemas['QueryBody'];
export type Row = Schemas['Row'];
export type Severity = Schemas['Severity'];

// Answers, named for what they hold.
export type Summary = Schemas['SummaryResponse'];
export type Status = Schemas['StatusResponse'];
export type CoverageReport = Schemas['CoverageResponse'];
export type FindingsPage = Schemas['FindingsResponse'];
