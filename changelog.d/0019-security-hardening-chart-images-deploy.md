[Breaking Changes]
- Packages and the all-in-one image no longer ship a fixed token
  encryption key. With the local SQLite database a random key is made on
  first start and kept beside the database; set `ENCRYPTION_KEY` yourself
  for a bound database service. Existing installs keep working: a
  configured key, including the old published one, is still accepted
  (with a warning), and an existing database keeps its old key. Rotate
  to a unique `ENCRYPTION_KEY` when you can.
- The Helm chart no longer gives the Tech Preview analyzers a service
  account token, and no longer mounts the token in the web server
  container. Set `console.analyzersUseServiceAccount` or
  `console.uiMountServiceAccountToken` to `true` to restore either.
- The chart's ingress now redirects HTTP to HTTPS by default; set
  `console.service.ingress.sslRedirect: false` to turn that off.

[Features]
- Optional NetworkPolicy for Kubernetes Terminal pods
  (`console.terminalNetworkPolicy.enabled`, off by default).
- New settings `ENCRYPTION_KEY_GENERATE` and
  `KUBERNETES_DASHBOARD_NAMESPACE`.

[BugFixes]
- A TLS certificate set through `CONSOLE_PROXY_CERT_PATH` or
  `CONSOLE_PROXY_CERT` now wins over a dev-certs directory. The
  all-in-one image generates its own self-signed certificate at first
  start instead of carrying a shared key.
- The Kubernetes dashboard is looked up only in its own namespace, and
  removing its login deletes only the objects Stratos created.
- The Kubernetes Terminal refuses shared connections for non-admin
  users and quotes Helm repository names in its setup script.
- Encryption keys made by the config-init job and the BOSH release use a
  proper random source.
