[Accessibility: 1.3.1 Info and Relationships]
- The messages at the bottom of the page and the "Back to navigation"
  link are each in a landmark ("Messages", "Skip links"), so a screen
  reader can list and jump to both.
- A page named after the thing it shows (an application, organization,
  space, quota, cell, endpoint, service or service instance) now has a
  page heading while that loads and when it cannot be loaded. It says
  what kind of page it is, for example "Application"; it was empty.

[BugFixes]
- The page of a Cloud Foundry endpoint that is not registered, such as
  an old bookmark, is no longer blank.
