[BugFixes]
- Ids taken from a page address or an API response are now encoded
  before they are placed in request paths (favorites, service keys,
  route and service bindings, quotas, organizations, spaces, apps).
- The `cf target` line on the CLI Info page quotes the org and space
  names like the other commands, for POSIX shells.
- The schema form and the Helm release values view ignore `__proto__`,
  `constructor` and `prototype` keys in the data they merge.
