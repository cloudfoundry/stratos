---
id: upgrade-notes
title: Upgrade Notes
sidebar_label: Upgrade Notes
---

This page lists the changes that can need action when you upgrade. The
[release notes](https://github.com/cloudfoundry/stratos/releases) have the full
list of changes. [Security Settings and Limits](../advanced/settings.md)
describes every setting named here.

## Upgrading from 5.7 or earlier

### Before you upgrade

1. Back up the database. The upgrade adds a table, and an older version cannot
   read a client secret saved by the new one. See
   [Going back to an older version](#going-back-to-an-older-version).
2. Check whether the UAA, Cloud Foundry, your Kubernetes clusters and your
   database use certificates the console trusts. If not, read the next section
   first, or users may not be able to sign in.
3. If your UAA signs tokens with a symmetric key, read
   [Token signatures](#token-signatures) first.

### Certificates are checked by default

Connections that skipped certificate checks now make them. Where you can, give
the console the certificate authority. Otherwise, opt out:

| Connection | How to opt out |
|------------|----------------|
| UAA and Cloud Foundry API, with the Cloud Foundry package or the all-in-one image | `SKIP_SSL_VALIDATION=true` |
| Cloud Foundry API lookup at start-up | `CF_API_SKIP_SSL_VALIDATION=true` |
| Automatically registered Cloud Foundry | `AUTO_REG_CF_SKIP_SSL_VALIDATION=true` |
| One Kubernetes cluster | Turn on Skip SSL for that endpoint |
| Every Kubernetes cluster | `KUBERNETES_USE_ENDPOINT_TLS=false` |
| Bound database service whose address asks for TLS | `DB_SSL_MODE=disable` |
| Artifact Hub and the repositories it names | `ARTIFACT_HUB_VERIFY_TLS=false` |

In the Helm chart, `uaa.skipSSLValidation` is now followed as written. Before,
`false` was treated as `true`. If your UAA's certificate is not trusted, set it
to `true`.

### Token signatures

Stratos now checks the signature of every token a UAA gives it, with the keys
at that UAA's `/token_keys` address. Most installations need no change. Check
yours if:

- the UAA signs with a symmetric key. The Stratos client must be allowed to read
  that key, which normally needs the `uaa.resource` authority.
- you use an OAuth2 server that is not a UAA and has no `/token_keys` address.
  It can no longer be used to sign in.

### Administrators and endpoints

- Admin scopes are compared by whole name. A user with `stratos.admin.readonly`
  is no longer an administrator when the admin scope is `stratos.admin`. List
  several scopes in `CONSOLE_ADMIN_SCOPE`, separated by commas, if you need to.
- Users who can register endpoints but are not administrators can no longer
  register one on a loopback or link-local address. An administrator can.

### Passwords and sessions

- When a user changes their password in Stratos, their other sessions end. A
  password changed directly in the UAA does not end them.
- A client address can make 10 sign-in attempts in 60 seconds. If many users
  reach the console through one address, raise `LOGIN_RATE_LIMIT_ATTEMPTS`.
- With SSO and no `SSO_ALLOWLIST`, sign-in returns only to the console's own
  host. Set `SSO_ALLOWLIST` if users come back through another address.

### Encryption key

Packages and the all-in-one image no longer contain an encryption key.

- If you set `ENCRYPTION_KEY` yourself, nothing changes.
- If you used the key from the package with a local SQLite database, the console
  keeps using it and logs a warning. That key is public, so set your own, then
  disconnect and reconnect your endpoints.
- If you used it with a database service, you must now set `ENCRYPTION_KEY`.

### Applications and charts

- A Git repository address that redirects to another host is refused when an
  access token or a password in the address is used.
- Git repositories can use only `http` and `https` addresses. Add others to
  `GIT_CLONE_ALLOWED_SCHEMES`.
- Uploads, downloads, Kubernetes Terminals and Helm installs have limits. The
  defaults are generous; raise them if you reach one.
- An HTML, XML or SVG response opened directly through the console is now
  downloaded, not displayed. See `PROXY_EXTRA_RESPONSE_CONTENT_TYPES`.

### Helm chart

- The chart needs Kubernetes 1.35 or later and Helm 3 or later.
- PodSecurityPolicy support is gone, because Kubernetes 1.25 removed that API.
  Remove `console.pspEnabled`, `console.pspName`, `console.pspAnnotations` and
  `console.pspExtraLabels` from your values.
- The ingress class is set with the `ingressClassName` field, `nginx` by default,
  and the cluster needs an IngressClass of that name. Choose another with
  `console.service.ingress.ingressClassName`. A `kubernetes.io/ingress.class`
  annotation in your own values still works.
- The session cookie's domain comes only from `console.cookieDomain`, no longer
  from `env.DOMAIN`.
- The ingress redirects HTTP to HTTPS. Set
  `console.service.ingress.sslRedirect` to `false` to stop that.
- The analyzers no longer get a service account token.
  `console.analyzersUseServiceAccount` brings it back.
- The console runs in one container, from the all-in-one image. It is served
  over HTTPS only. `console.service.http`, `console.sslProtocols` and
  `console.sslCiphers` no longer do anything.
- The built-in database is PostgreSQL 19, not MariaDB. `database.*` replaces
  `mariadb.*`, and the chart stops with an error if a `mariadb` value is set.

#### Moving from the 4.x chart

A release made with the 4.x chart cannot be upgraded. Install the new chart as a
new release, in another namespace, and bring your endpoints over:

1. In the old console, sign in as an administrator. On the Endpoints page, open
   **Backup/Restore Endpoints** and make a backup. Choose which connections to
   include, and set a password for the file.
2. [Install the new chart](kubernetes/install.md) with the same UAA.
3. In the new console, open the same page and restore the file. The database
   versions differ, so tick **Ignore different database versions**.
4. Check the endpoints, then uninstall the old release.

A restored connection belongs to the user who made it, so users who sign in
through the same UAA keep theirs. The local admin user is a new user in the new
console and has to connect its endpoints again. Nothing else in the old database
is carried over, such as favorites and API keys.

### New installations

First-run setup asks for a token. Consoles that are already set up do not. See
[The setup token](access.md#the-setup-token).

### Going back to an older version

The new version encrypts the UAA client secret that the setup page saved, and
older versions cannot read it. To go back, either:

- restore the database backup from before the upgrade, or
- delete the `CONSOLE_CLIENT_SECRET` row from the `config` table, then set
  `CONSOLE_CLIENT_SECRET` as an environment variable. Delete the row first,
  because a saved value is used before the environment variable.

Consoles that get their UAA settings from the environment or from Cloud Foundry
are not affected.

The client secret of a Kubernetes endpoint that was connected with an OIDC
kubeconfig is encrypted too. After going back without the database backup,
disconnect such an endpoint and connect it again.
