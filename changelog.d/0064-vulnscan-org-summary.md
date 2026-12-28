[Features: Vulnerability Scanning]
- Vulnerabilities has a page for orgs: how many of an org's apps and instances
  are affected, its vulnerabilities by severity, and what its apps did at the
  scanner's last check. An org opens its vulnerabilities, and a vulnerability
  opens the orgs that have it
- Org auditors, who see no app, get this page with the orgs they audit. Until
  now Vulnerabilities had nothing for them
- The totals of Vulnerabilities say how many apps and instances there are, not
  only how many are affected
- The page for orgs and the new totals need a vulnscan scanner newer than
  v0.1.0-alpha.4. With an older one, the page says that the scanner has to be
  updated, and the totals stay as they were

[Chores: Vulnerability Scanning]
- End-to-end tests of the page for orgs, with a real scanner and Cloud Foundry:

| Area        | What is tested                                                         |
|-------------|------------------------------------------------------------------------|
| Page        | Reached from Vulnerabilities; totals, and the time they are from       |
| Lists       | An org opens its vulnerabilities; one of them opens the orgs with it   |
| Org auditor | Is taken to this page, and gets only orgs that Cloud Foundry shows them |

- The test of the org auditor needs their user in the secrets profile
  (`creds.roles.orgAuditor`) and a console that signs in with the UAA. Both
  tests need `E2E_VULNSCAN_URL`, so CI skips them.
