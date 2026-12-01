[Features]
- The page header has a Back button that returns to the previous
  console page, named for that page.
- About, Profile, API Keys and Notifications have a Close button and a
  first breadcrumb that return to the page you were on before opening
  them. They close like a dialog: the pages leave the tab's history, so
  Back from there goes to the page before. One opened from another, such
  as Diagnostics from About, closes back to that one.
- Back, Close and that breadcrumb keep working after a reload of the
  tab.
[BugFixes]
- Side menu items open the top of their section again. They had
  reopened the last page used in the section, so Cloud Foundry showed
  the endpoint last used instead of the endpoint list.
- Back no longer bounces off a page that redirects: the Applications
  page opened for one Cloud Foundry, and the Cloud Foundry or Kubernetes
  list when only one endpoint is connected.
- After a link inside a page opens another page, the next Tab goes to
  the page header's Back button. Before, Tab went on through the rest of
  the new page and out to the browser's own controls first.
