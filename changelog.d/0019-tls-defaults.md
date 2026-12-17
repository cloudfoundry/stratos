[Breaking Changes]
- The Helm chart now honours `uaa.skipSSLValidation`. Before, an
  explicit `false` was rendered as `true`, and installs that set
  `env.DOMAIN` or `env.UAA_HOST` (SCF values) always got `true`. The
  default is `false`, so installs that relied on the old behaviour must
  set `uaa.skipSSLValidation: true`.

[Features]
- New settings control certificate verification where it was always
  skipped: `CF_API_SKIP_SSL_VALIDATION` (startup lookup of the Cloud
  Foundry API), `AUTO_REG_CF_SKIP_SSL_VALIDATION` (auto-registered
  endpoint) and `KUBERNETES_USE_ENDPOINT_TLS` (Helm, dashboard and
  terminal clients use the endpoint's own Skip SSL and CA). Their defaults
  are described under Breaking Changes in the TLS verification entry. The
  Helm value `console.localAdminSkipSSLValidation` (default `true`)
  controls `SKIP_SSL_VALIDATION` when the local admin user is enabled.

[BugFixes]
- The Google token refresh for GKE endpoints now verifies Google's
  certificate whatever the cluster's Skip SSL setting is.
