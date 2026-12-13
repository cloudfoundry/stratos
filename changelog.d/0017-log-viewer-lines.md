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
