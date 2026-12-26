[Features: Vulnerability Scanning]
- A new **Vulnerabilities** page in the side navigation shows the known
  vulnerabilities in the apps a user can see, over every connected Cloud
  Foundry that a registered scanner serves: the affected droplets and
  their apps, totals by severity, and lists by app, by CVE, by package
  and by buildpack. A Cloud Foundry whose answer is missing is named on
  the page with the reason, not left out silently.
- Checkboxes filter the page by Cloud Foundry, org, space, app, severity
  and group of droplets: those running, those that can be deployed, and
  those that fail to start. The filters are kept in the address, so a
  filtered view can be bookmarked or shared. **Hide filters** leaves one
  line that says what they are.
- The lists show as a table or as cards. One that is read in full sorts
  by any column, and by several at once, the same in both, and its table
  ends with a row of totals over every page. The list by app counts its
  apps and findings there, the other three sum their count columns.
  **About these counts** says what each list counts.
- Every number takes in what any of the scanner's engines reports, and
  each row names the engines that reported it.
- The sort options of these lists choose how a column sorts: names in
  natural order or character by character, with or without regard to
  case, and versions by version number or in natural order.
- The columns of these lists can be moved, hidden and resized, for the
  table and the cards apart: with the mouse on the headers, or with the
  **Columns** button, which also works by keyboard. There a column can
  also be fixed, so that it stays in view when the table scrolls
  sideways. The browser keeps the choice for each list.
- The filtered findings export as CSV or JSON lines, one file per Cloud
  Foundry.
- Each app gets a **Vulnerabilities** tab (findings for its current
  droplet, the others it could run, and its scan history) and a card on its
  Summary tab. Both stay hidden while no scanner serves the app's Cloud
  Foundry, and the page shows in the side navigation only once a scanner
  endpoint is registered, so consoles without a scanner look the same as
  before.
- The pages need a scanner whose API takes a list as `droplets`, and
  `exclude`, in a query, gives `affected_droplets` in a summary and
  `engines` with packages and buildpacks, and counts what every engine
  reports in `by_severity`.

[Features: Applications]
- Extensions can add cards to an app's Summary tab.

[Accessibility: 2.4.3 Focus Order]
- Focus stays where it is when only the query part of the address
  changes, on every page. Before, it went to the page's header when no
  control had it, as it still does when a new page opens.

[BugFixes]
- The Cloud Foundry card of the home page loads its numbers again when an
  earlier load failed. It kept showing "-" after the endpoint was
  connected, until the browser page was reloaded.
- The label of a form field stands clear of the outline round the focused
  field. A letter that goes below the line, such as "g" or "p", ran into
  it.
- "Review" and "Check trust now" in the Connect and Register dialogs look
  like links and show the pointer and a highlight under the mouse.
- The button that leaves the registration shown from the Connect step reads
  "Return", or "Save and Return" when it saves changed TLS settings, where
  it read "Next".
