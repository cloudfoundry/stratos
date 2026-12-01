[BugFixes]
- A Cloud Foundry or Kubernetes endpoint page leads back to the endpoint
  list through a breadcrumb while more than one endpoint is connected.
  Before, the only way back was the main menu, which now reopens the
  last page visited in its section, so it took a second click.
- A page opened from a Home page shortcut shows a Home breadcrumb that
  leads back to the Home page.
- The pages inside a Cloud Foundry endpoint (organization, space,
  application, quota and the like) also start their breadcrumbs with a
  Cloud Foundry breadcrumb to the endpoint list, while more than one
  endpoint is connected.
