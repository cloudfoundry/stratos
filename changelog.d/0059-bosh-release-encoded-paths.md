[BugFixes: Vulnerability Scanning]
- With the BOSH release, the web server now passes a request path under
  `/pp/` to the backend as it came. It decoded the path before, so the
  Vulnerabilities page could not ask how many runtimes a scanner could not
  read.
