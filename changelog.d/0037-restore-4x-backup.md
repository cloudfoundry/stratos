[BugFixes]
- Endpoint backups made with Stratos 4.x can be restored with their
  connections. Restoring one that held connections used to stop with
  "Failed to overwrite token". The database versions differ, so tick the
  box that ignores the version when restoring.
