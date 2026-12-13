[BugFixes]
- A Helm repository index that lists a chart with no versions no longer
  crashes the console, and one bad index no longer stops the repository
  sync.
- The Kubernetes analysis container no longer crashes when status and run
  requests arrive at the same time.
- A Cloud Foundry endpoint that reports a negative or absurd page count no
  longer crashes the console or makes it reserve large amounts of memory.

[Features]
- The console now limits request and response sizes, the number of
  endpoints in one proxied request, cf push uploads (file size, file count,
  total size, time) and git clones, terminal and SSH messages, polled job
  tracking, and Helm index, chart and icon downloads. The defaults are
  generous; each limit is a setting (the new `limits` map in the Helm
  chart values, or an environment variable of the same name).
