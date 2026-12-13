[BugFixes]
- Deploying from a Git repository no longer stores the access token in
  the application's `STRATOS_PROJECT` environment variable, and a
  `manifest.yml` that is a symbolic link in the repository is no longer
  read or rewritten.
- Helm chart lists, chart details and repository syncs only use the
  Helm repositories the signed-in user can see. The Artifact Hub routes
  now honour `ARTIFACT_HUB_DISABLED`.
- The endpoint proxy refuses endpoints the user cannot see and request
  paths that leave the endpoint's own path.
- New backups are encrypted with an authenticated format, so a changed
  backup or a wrong password is reported as an error. Backups made
  earlier can still be restored. Restoring refuses endpoints whose GUID
  is not a UUID.

[Features]
- The number of Helm repository syncs that can wait in the queue is now
  set with `HELM_SYNC_QUEUE_SIZE` (default 100).
