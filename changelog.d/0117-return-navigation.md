[Features]
- The page header has a Back button that returns to the previous
  console page, named for that page.
- About, Profile, API Keys and Notifications have a Close button and a
  first breadcrumb that return to the page you were on before opening
  them.
[BugFixes]
- Side menu items open the top of their section again. They had
  reopened the last page used in the section, so Cloud Foundry showed
  the endpoint last used instead of the endpoint list.
- Back no longer bounces off a page that redirects: the Applications
  page opened for one Cloud Foundry, and the Cloud Foundry or Kubernetes
  list when only one endpoint is connected.
