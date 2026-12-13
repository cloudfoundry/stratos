[Features]
- First-run setup can require a token: set `SETUP_TOKEN` (Helm:
  `console.setupToken`) and send it in the `X-Stratos-Setup-Token` header
  or a `setup_token` form field. Without it, setup stays open as before
  and a warning is logged.
- Login attempts are limited per client address. `LOGIN_RATE_LIMIT_ATTEMPTS`
  and `LOGIN_RATE_LIMIT_WINDOW_IN_SECS` (Helm: `console.loginRateLimitAttempts`,
  `console.loginRateLimitWindowInSecs`) set the limit; the default is 10 per
  60 seconds.

[BugFixes]
- The setup UAA check no longer connects to loopback or link-local
  addresses and answers every failure with one message. A UAA on the same
  host as the console needs `SETUP_ALLOW_LOCAL_UAA=true`.
- SSO login is tied to the browser that started it, and an endpoint SSO
  login starts only for endpoints that allow SSO. When `SSO_ALLOWLIST` is
  empty the return address must now be this console's own host.
- API keys stop working when their owner can no longer get a UAA token,
  and no longer write a session cookie.
- A refused UAA login now shows one fixed message instead of UAA's wording.
- Login posts from another site are refused, and a login for an unknown
  local user takes as long as one for a known user.
- Updating an endpoint changes only the endpoint named in the URL.
- The user invite check requires GUIDs and a manager role for the
  requested org and the calling user, and the reply no longer carries
  invite links.
- Anonymous requests no longer create sessions when the console runs on
  Cloud Foundry, and CSP reports are marked signed in only when they are.
- Local-admin setup rejects passwords longer than 72 bytes before saving.
