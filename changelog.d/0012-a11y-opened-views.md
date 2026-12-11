[Accessibility: 1.3.1 Info and Relationships]
- A dialog is named by its heading.
- Headings no longer skip a level in the header's panels, in the role
  editor and on a Kubernetes node's metrics.

[Accessibility: 1.4.3 Contrast (Minimum)]
- Readable now: the titles of completed steps, "Dismiss" on a message,
  the card of a disconnected endpoint, the match case button when on,
  and a red button under the mouse.
- Readable now in dark mode: the role editor, the fields for a backup's
  password, and the selected choice in the dialogs that bind a security
  group and add a user and on the Events page.

[Accessibility: 2.5.8 Target Size (Minimum)]
- The resource groups on the performance diagnostics page are tall
  enough to press. They also say whether they are open.

[Accessibility: 3.3.1 Error Identification]
- A form error is tied to its field for a screen reader on the forms of
  autoscaler policies, Git endpoints, endpoint backups, app deployment,
  Helm charts and environment variables, and is announced when it comes
  up while the form is in use.

[BugFixes]
- A Helm release's Summary page shows the status of the release, spaces
  out its facts, and gives each pod and container state a color of its
  own.
- A Helm chart's readme has its headings, links and code formatted, and
  a chart without an icon shows the Helm one.
- The label of a number card stays inside the card.
- A space without a quota no longer offers the Edit and "Apply to
  spaces" buttons, which did nothing.
