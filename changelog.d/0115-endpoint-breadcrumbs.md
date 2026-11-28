[BugFixes]
- A Cloud Foundry or Kubernetes endpoint page leads back to the endpoint
  list through a breadcrumb while more than one endpoint is connected.
  Before, the only way back was the main menu, which now reopens the
  last page visited in its section, so it took a second click.
- A page opened from a Home page shortcut shows a Home breadcrumb that
  leads back to the Home page.
