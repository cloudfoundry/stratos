[Features: Vulnerability Scanning]
- Look up a CVE answers whether the apps you can see have one vulnerability, by
  its CVE, GHSA or GO ID, and lists where it is. It says "No app you can see is
  affected" only when everything was checked. Otherwise it lists what was not,
  such as apps that are not scanned yet or a Cloud Foundry that did not answer.
  The address of the page has the ID, so an answer can be shared as a link
- Scanner status shows admins and global auditors how each scanner is doing: the
  last complete check for apps, how many apps and droplets are scanned, why scans
  failed, the engines, and the age of their vulnerability databases
- The switch at the top of the vulnerability pages leads to both, and has the
  pages that the viewer may see
[Chores: Vulnerability Scanning]
- The end-to-end tests also cover the lookup and the scanner status. They need
  `E2E_VULNSCAN_URL`, so CI skips them
