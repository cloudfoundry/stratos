[Breaking Changes]
- Certificate verification is now on by default where it was off. To keep
  the old behaviour, opt out with the setting named in each item.
  - Kubernetes endpoints: Helm, the dashboard and the terminal use each
    endpoint's own Skip SSL and CA settings. An endpoint with a private
    CA needs that CA, or Skip SSL, in its registration. Set
    `KUBERNETES_USE_ENDPOINT_TLS=false` to skip verification for every
    cluster again.
  - Cloud Foundry hosting: the start-up lookup of the Cloud Foundry API
    verifies its certificate. Set `CF_API_SKIP_SSL_VALIDATION=true` (or
    `SKIP_SSL_VALIDATION=true`) to skip it.
  - The auto-registered Cloud Foundry endpoint follows
    `AUTO_REG_CF_SKIP_SSL_VALIDATION`, then `SKIP_SSL_VALIDATION`, and
    verifies by default (or when `AUTO_REG_CF_CA_CERT[_PATH]` is set).
    Set `AUTO_REG_CF_SKIP_SSL_VALIDATION=true` to skip it.
  - The Cloud Foundry zip and the all-in-one image no longer ship
    `SKIP_SSL_VALIDATION=true`. A foundation or UAA with an untrusted
    certificate needs `cf set-env <app> SKIP_SSL_VALIDATION true` and a
    restage (or `docker run -e SKIP_SSL_VALIDATION=true`).
  - With a bound database service, `DB_SSL_MODE` unset now follows the
    service URI's `sslmode` (Postgres) or `tls` (MySQL). A service that
    asks for TLS now gets it. `DB_SSL_MODE=disable` keeps TLS off.
  - Helm chart: `COOKIE_DOMAIN` is no longer taken from `env.DOMAIN`.
    Installs that relied on the shared-domain cookie set
    `console.cookieDomain`.

[Features]
- BOSH release: the new job property `stratos_ui.backend.ca_cert` (and
  `stratos_ui.backend.ca_cert_name`) makes the frontend verify the
  backend's certificate. Empty keeps today's behaviour.

[BugFixes]
- The config-init container verifies the Kubernetes API server with the
  cluster CA instead of skipping verification.
- Requests made by the guarded HTTP client through `HTTP_PROXY` or
  `HTTPS_PROXY` now have their target host checked against the blocked
  ranges before the proxy is used.
