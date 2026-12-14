[Features]
- New setting `HELM_ICON_CONTENT_TYPES` (comma-separated image types)
  limits which chart icon types Jetstream will serve. Unset keeps the
  defaults: PNG, JPEG, GIF, WebP, ICO, BMP and SVG.

[BugFixes]
- Chart icons are cached under a fixed name and served with a type
  taken from the file content. Files that are not an accepted image show
  the placeholder icon.
- Chart icon and chart archive downloads accept only http(s) URLs and no
  longer connect to loopback or link-local addresses.
- The Kubernetes dashboard proxy no longer forwards the Stratos session
  cookie, Authorization or XSRF headers to the dashboard service.
- The Kubernetes dashboard sign-in cookie is a session cookie marked
  Secure and SameSite=Strict and limited to that endpoint's dashboard
  path, and the dashboard service can no longer set other cookies.
- Confirmation dialogs show names as plain text instead of HTML.
- The route service page reads the route address from Cloud Foundry and
  asks for confirmation before unbinding or rebinding.
- The Git tab's Compare action opens only http(s) links.
- Chart readmes no longer apply class, id or style attributes from the
  chart's own markup.
