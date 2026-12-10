[Accessibility: 1.3.1 Info and Relationships]
- The choices to add or remove roles, to pick the service instance for
  a route, and to edit service parameters as a form or JSON are each a
  named group. The arrow keys now move between "Add Roles" and "Remove
  Roles".
- The getting started steps of the CF CLI pages are a numbered list.
- Section titles in the forms that register and edit an endpoint, the
  source upload of a deploy, and the Helm chart and Kubernetes summary
  pages, and the title of a side panel, no longer have the same heading
  level as the page's own title.
- On Add Route, the list of routes already attached has a name of its
  own.

[Accessibility: 1.4.3 Contrast (Minimum)]
- A loading message that shimmers stays readable as the light passes
  over it; its letters faded to about 2:1.
- The colors of a JSON tree, such as a Helm release's values, are
  readable in dark mode, and its numbers in light mode.

[Accessibility: 2.5.8 Target Size (Minimum)]
- The links to the versions of a Helm chart are tall enough to press.

[Accessibility: 4.1.2 Name, Role, Value]
- The "Live Updates" switch on a workload has its label. It had none,
  on the screen or for a screen reader.
- A number card without alerts no longer has an empty button, and one
  with alerts says how many there are of each kind.
- A branch of a JSON tree says whether it is open.
- The namespace menu of a Kubernetes list that is not split by
  namespace is turned off; it only looked so.

[BugFixes]
- A quota's page, and the pages that edit a quota, show their own
  heading and buttons, such as Edit and "Apply to organizations". They
  showed the Cloud Foundry endpoint's heading.
- Leaving one of those pages no longer leaves the Cloud Foundry tabs on
  the next page.
- The History tab of a Helm release lists its revisions. It said it was
  loading and never stopped.
