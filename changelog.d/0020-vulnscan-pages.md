[Features: Vulnerability Scanning]
- A new **Vulnerabilities** page in the side navigation shows the known
  vulnerabilities in the apps a user can see, over every connected Cloud
  Foundry that a registered scanner serves: totals by severity, and
  lists by app, by CVE, by package and by buildpack. Filters (Cloud
  Foundry, org, space, app, severity, and running droplets, deployable
  ones or both) are kept in the address, so a filtered view can be
  bookmarked or shared. A Cloud Foundry whose answer is missing is named
  on the page with the reason, not left out silently.
- The lists show as a table or as cards. One that is read in full sorts
  by any column, and by several at once, the same in both, and its table
  ends with a row of totals over every page. The list by app counts its
  apps and findings there, the other three sum their count columns.
- The columns of these lists can be moved, hidden and resized, for the
  table and the cards apart: with the mouse on the headers, or with the
  **Columns** button, which also works by keyboard. The browser keeps the
  choice for each list.
- The filtered findings export as CSV or JSON lines, one file per Cloud
  Foundry.
- Each app gets a **Vulnerabilities** tab (findings for the droplets it
  runs, droplets it could run, and its scan history) and a card on its
  Summary tab. Both stay hidden while no scanner serves the app's Cloud
  Foundry, and the page shows in the side navigation only once a scanner
  endpoint is registered, so consoles without a scanner look the same as
  before.
- The pages need a scanner whose API takes `droplets: all` in a query
  and gives `total`, the number of all the findings, with each page of
  them.

[Features: Applications]
- Extensions can add cards to an app's Summary tab.

[Accessibility: 2.4.3 Focus Order]
- Focus stays where it is when only the query part of the address
  changes, on every page. Before, it went to the page's header when no
  control had it, as it still does when a new page opens.

[BugFixes]
- The label of a form field stands clear of the outline round the focused
  field. A letter that goes below the line, such as "g" or "p", ran into
  it.
- "Review" and "Check trust now" in the Connect and Register dialogs look
  like links and show the pointer and a highlight under the mouse.
- The button that leaves the registration shown from the Connect step reads
  "Return", or "Save and Return" when it saves changed TLS settings, where
  it read "Next".
