[Breaking Changes]
- First-run setup now needs a setup token. If `SETUP_TOKEN` is not set,
  the console makes one at start-up and writes it to its log; paste it
  into the Setup token field of the setup page. On Kubernetes the chart
  keeps the token in the release secret (`console.setupToken` sets it).
  Scripts that call the setup requests directly must send it in the
  `X-Stratos-Setup-Token` header. `SETUP_TOKEN_REQUIRED=false` (Helm:
  `console.setupTokenRequired: false`) restores the open setup; the
  console then logs a warning at start-up. Installs that are already set
  up are not affected.

[Features]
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
