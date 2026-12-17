[Chores]
- The build workflows use the current releases of their GitHub actions,
  which run on Node.js 24, and CodeQL action v4. Dependabot now keeps
  them up to date.
- The workflows read the Go version from `.tool-versions`, so a release
  is built with exactly the version named there.
