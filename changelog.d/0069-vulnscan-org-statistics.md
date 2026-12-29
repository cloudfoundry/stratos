[Features: Vulnerability Scanning]
- Statistics on the page for orgs has cards: the orgs with the most critical
  vulnerabilities, the vulnerabilities in the most orgs, how many have a fix, and
  what the apps do now. They count the orgs that the filters leave, as the totals
  do
[Chores: Vulnerability Scanning]
- The end-to-end test of the page for orgs compares these cards with the totals.
  It needs `E2E_VULNSCAN_URL`, so CI skips it
