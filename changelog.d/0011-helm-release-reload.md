[BugFixes]
- Installing, upgrading or deleting a Helm release finishes once the
  cluster has done it. It used to wait for the release list of every
  connected cluster as well, so one slow or unreachable cluster held
  it up.
- A deleted Helm release no longer comes back in the list when the
  list was already loading during the delete.
