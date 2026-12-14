[Features: Vulnerability Scanning]
- A new frontend package, `@stratosui/vulnscan-core`, holds the logic
  the vulnerability pages will use: request building from filters,
  counts added up over several Cloud Foundry foundations, findings
  merged and paged across foundations in the scanner's own order, and
  the choice of which pages a user can open. Its types are generated
  from the scanner's API description. It has no Angular code
  and no pages use it yet.
