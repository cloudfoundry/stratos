[Accessibility]
- The documentation has a page on accessibility: the keys, what a screen
  reader gets, the display, and how to report a problem
- On the documentation site, links in text are underlined, the colors of
  code are readable, the keyboard can scroll a wide table, and the
  checkboxes of a checklist have a name
- The search box of the documentation site no longer takes the focus back
  when its index has loaded and you have moved on

[BugFixes]
- The Website and Support links of the side menu lead to the Stratos
  documentation and to the GitHub issues. Before, the page did not open
  and the address was not the project's. A deployment with its own
  `company-config.json` keeps its links, and can set a support page with
  `supportUrl`
- The home link of the Helm chart opens the Stratos documentation
