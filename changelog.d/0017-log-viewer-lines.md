[Features]
- Local Settings has a "Log viewer lines" field: how many lines the
  application log, deploy output and firehose views keep before dropping
  the oldest, from 100 to 10,000 (default 1000). A long `cf push` no
  longer has to scroll its staging output out of a fixed 1000-line
  window (#5537).

[BugFixes]
- The application Log Stream tab now opens with the newest lines
  log-cache holds, as `cf logs --recent` does. It showed the oldest
  1000, then jumped to live output, so an app with more than 1000 cached
  lines lost everything in between.
- The Log Stream tab showed no recent lines on foundations whose system
  domain is not named `sys` (for example `api.system.<domain>`): it
  guessed log-cache's address from the API address. It now uses the
  `log_cache` link the API root publishes.
- A log view could keep more lines than its window allowed: after
  reusing a dropped batch for a single line, it lost count of how many
  lines it held.
