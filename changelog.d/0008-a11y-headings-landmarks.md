[Accessibility: 1.3.1 Info and Relationships]
- The bar above a page's content (the tab's name or breadcrumbs, and the
  page's buttons) is now a region named "Page actions", and the tab's
  name in it is a heading, so a screen reader can list and jump to both.
- A Marketplace service's page now has its name as the page heading.
- The login, logout, "Domain mismatch", "Upgrade in progress" and "There
  are no registered endpoints" pages now have a main landmark, and the
  three messages are page headings.
- The "Page not found" page has a main landmark. Its Home button is a
  link, and the ":(" is gone.
- Headings no longer skip a level on the user profile, the CLI
  instructions, the first step of adding an application, service or
  endpoint, a service instance's summary, and the notice of an endpoint
  that does not answer. A tile's label is no longer marked as a heading,
  which its button hid anyway. All look as before.

[Accessibility: 1.1.1 Non-text Content]
- The logo on the sample login page in the example extensions has a text
  alternative.

[Accessibility: 1.4.10 Reflow]
- The "Page not found" page fits a window 320 pixels wide, with no
  sideways scrolling.
