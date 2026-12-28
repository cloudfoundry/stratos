[Chores: Vulnerability Scanning]
- End-to-end tests now cover the Vulnerabilities page and an application's
  vulnerabilities, with a real scanner and Cloud Foundry:

| Area               | What is tested                                                      |
|--------------------|---------------------------------------------------------------------|
| No scanner         | No menu entry, no application tab or card; the page says why        |
| Scanner endpoint   | Registering shows the menu entry, unregistering removes it          |
| Totals             | Droplets and apps affected; droplets with an unreadable runtime     |
| Filters            | Severity, droplets and Cloud Foundry; Reset                         |
| Lists              | By app, CVE, package and buildpack; sorting by a column             |
| Statistics         | The cards are filled in; an app in a card opens that application    |
| Export             | The CSV file is complete, with its name and header                  |
| Application        | The Summary card and the Vulnerabilities tab agree; history         |
| Access             | A user gets the findings of only the apps Cloud Foundry shows them  |

- The access test compares the export with the user's own application list,
  and asks by GUID for an application the user cannot see, which is refused.
- To run them, set `E2E_VULNSCAN_URL` to the scanner's address, and
  `E2E_VULNSCAN_CA_FILE` to its CA certificate if it needs one. Without a
  scanner only the first row of the table is tested. The tests are in
  `e2e/tests/vulnscan/vulnscan.spec.ts` and run in Chromium.
- Not covered by them: the org, space and app filters, arranging columns,
  the card layout, other browsers and screen readers.
