[Features: Vulnerability Scanning]
- The page for orgs leaves out the orgs without a vulnerability of the chosen
  severities, says how many there are, and has a button to show them. An org
  with an app that has no scan result stays, and its row says so. So does
  every org while some are chosen in the filter
- By CVE on the page for orgs names up to three of the orgs that have the
  vulnerability, not only how many there are. With several Cloud Foundries, each
  name has its Cloud Foundry
- Severity is now directly above the lists of vulnerabilities, and stays there
  when the filters are hidden
- "Hide totals" leaves more room for these lists. Warnings are always shown
[Features: Lists]
- The Columns panel says "Freeze" and "Unfreeze" for keeping a column in view,
  in place of "Fix" and "Fixed", and has them beside the other controls of the
  column
[Chores: Vulnerability Scanning]
- The end-to-end test of the page for orgs also covers the names of the orgs,
  showing and hiding the orgs without a vulnerability, and hiding the filters
  and totals. It needs `E2E_VULNSCAN_URL`, so CI skips it
