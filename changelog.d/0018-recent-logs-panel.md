[Features]
- The application Log Stream tab and the deploy output view have a
  "Recent logs" button. It reads the app's newest log lines from
  log-cache, as many as the "Log viewer lines" setting keeps, into a
  separate panel below the live view, so lines that scrolled out (such
  as the start of a `cf push`) can be read again. The panel says when
  log-cache held fewer lines than that (#5537).

[BugFixes]
- Reading recent log lines no longer refreshes the sign-in token when
  log-cache answers 429, which it sends when a response would be too
  large. A 429 that kept coming retried forever; the read now halves its
  size, as `cf logs` does, and refreshes the token on a 401 instead.
