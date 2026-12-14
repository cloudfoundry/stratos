[Features]
- The Foundational Shape diagnostics page can now time the backend. A
  new "Backend cost baseline" measurement, with its request cost stated,
  reads organizations, spaces, apps, service instances and routes both
  ways, as raw CF API through the console proxy and through the
  console's own handler, and shows the median of five one-at-a-time
  reads as paired bars with the numbers beside them. Server time comes
  from the browser's Resource Timing when it has an entry, and the page
  says when only the wall clock was used. The page also lists how long
  each drain and measurement it ran took, and records whether it was
  served with a CSP nonce, so two exports taken before and after an
  operator changes the nonce setting can be compared. All of it is in
  both exports, the spreadsheets and the comparison (#5702).
