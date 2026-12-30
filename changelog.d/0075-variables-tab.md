[Features]
- On an application's Variables tab, a button on each row copies the value
  of the variable, also while it is hidden.

[BugFixes]
- On the Variables tab, a shown value is hidden again after it has changed
  or its variable was deleted, a long value is cut to one line, and sorting
  by value no longer gives away the order of the hidden ones.
- The copy button of the All Variables block copies what the block shows.
  Right after "Hide secrets" it could still copy the secrets. Its name now
  says whether they are included.
- The copy buttons on the CLI page of an endpoint and of an application
  copy the fixed commands, such as `cf login`. They copied nothing.
- Variables and service credentials with a harmless name, such as
  `KEYCLOAK_URL` and `BYPASS_CACHE`, are no longer hidden.
