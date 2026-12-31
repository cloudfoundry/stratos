[Features: Vulnerability Scanning]
- The vulnerability lists have a button that copies a vulnerability ID
- The scanner status page counts the buildpacks in running droplets with
  findings, with a link to them, instead of the droplets of each kind
- An app's **Vulnerabilities** tab lists the findings in its current droplet,
  the worst first. While a deployment gives the app two current droplets, each
  finding says which of them has it
- **Look up a CVE** takes up to 100 IDs at once and answers each. They are chosen
  from a list of the vulnerabilities in your apps, typed or pasted

[BugFixes: Vulnerability Scanning]
- **Look up a CVE** says when the list of the affected apps could not be read in
  full, with a button to read it again. The list looked complete before
- **Look up a CVE** says once, with one button to try again, that a Cloud Foundry
  gave no answer
- An app's **Vulnerabilities** tab and the card on its Summary say that the
  findings are not known when the current droplet is not fully scanned, or there
  is no current droplet. They said "none" before

[BugFixes]
- In the table view of a list, the button that copies a link is level with it,
  as in the lists of routes

[Accessibility: 4.1.3 Status Messages]
- **Look up a CVE** announces to screen readers that the list of the affected apps
  could not be read

[Accessibility: 2.4.3 Focus Order]
- The button to read the list of **Look up a CVE** again keeps the focus on the
  page

[Accessibility: 2.5.8 Target Size (Minimum)]
- In the card view of a list, a copy button stays beside its value when the
  value wraps, apart from the link below it
