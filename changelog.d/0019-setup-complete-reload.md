[BugFixes]
- The console now opens as soon as first-run setup is saved. Before, the
  backend answered 503 to every API call, and kept the setup endpoints
  open, until it was restarted.
