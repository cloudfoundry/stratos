[Features: Vulnerability Scanning]
- By CVE on the page for orgs has a column with the affected apps: their names
  when there are five or fewer, else how many. It needs a scanner that counts
  them, v0.1.0-alpha.5 or later, and is left out with an older one. Someone who
  may only see the numbers of an org gets the number
- The warning about programs whose version could not be read now leads to a page
  that lists them: the app, with a link to it, its org and space, the program,
  its file and the reason. The page needs v0.1.0-alpha.5 of the scanner too, and
  says so with an older one
- The page for orgs has the same warning, over all the orgs, and the row of an
  org says when it has such a program. The org is no longer left out as one
  without a vulnerability. An older scanner does not count them there, and the
  page says so
[Chores: Vulnerability Scanning]
- The end-to-end tests also cover the apps of a vulnerability and the page of the
  programs that could not be read. They need `E2E_VULNSCAN_URL`, so CI skips
  them, and now a scanner of v0.1.0-alpha.5 or later
