[BugFixes]
- The Organization field of the wizards, such as the ones that create an
  application or a service instance, no longer waits until every application
  of the Cloud Foundry has been counted. On a large foundation that took
  minutes. The Organizations tab shows its rows at once and fills in the
  Spaces and Apps columns when the counts are there.

[Chores]
- The browser tests that create a user-provided service instance expect the
  current error texts, and wait for the list of spaces on a large foundation.
