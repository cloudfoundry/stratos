---
title: Security Settings and Limits
sidebar_label: Security Settings and Limits
---

The backend has settings for certificate checks, sign-in, sessions and the
size of the work it accepts. Every one has a default, so most installations
need none of them.

To see what changed between releases, read the
[upgrade notes](../deploy/upgrade-notes.md).

## Setting a value

Each setting is an environment variable of the backend.

| Deployment | How to set it |
|------------|---------------|
| Cloud Foundry | `cf set-env console <NAME> <value>`, then restage |
| Docker, single container | `docker run -e <NAME>=<value> ...` |
| Kubernetes (Helm) | `--set limits.<NAME>=<value>`, unless the tables below name a chart value |

The chart passes every entry of its `limits` map to the backend as an
environment variable, so any setting on this page can go there.

Sizes are in bytes. A size, count or time that is not a positive whole number
is ignored and the default is used.

## First-run setup

These apply only while the console has not been set up. See
[The setup token](../deploy/access.md#the-setup-token).

| Setting | Default | What it does |
|---------|---------|--------------|
| `SETUP_TOKEN` | made at start-up | The token the setup page asks for. Chart value: `console.setupToken`. |
| `SETUP_TOKEN_REQUIRED` | `true` | `false` lets anyone who can reach the console run setup. Chart value: `console.setupTokenRequired`. |
| `SETUP_ALLOW_LOCAL_UAA` | `false` | `true` lets setup use a UAA on a loopback or link-local address. |

## Certificate checks

| Setting | Default | What it does |
|---------|---------|--------------|
| `SKIP_SSL_VALIDATION` | `false` | `true` skips certificate checks for the UAA. It is also the default for the next two settings. |
| `CF_API_SKIP_SSL_VALIDATION` | `SKIP_SSL_VALIDATION` | Skips the check when a console running in Cloud Foundry looks up the Cloud Foundry API at start-up. |
| `AUTO_REG_CF_SKIP_SSL_VALIDATION` | `SKIP_SSL_VALIDATION` | Registers the automatic Cloud Foundry endpoint with certificate checks off. The default is `false` when `AUTO_REG_CF_CA_CERT` or `AUTO_REG_CF_CA_CERT_PATH` is set. |
| `KUBERNETES_USE_ENDPOINT_TLS` | `true` | Helm, Kubernetes Dashboard and Kubernetes Terminal connections follow the endpoint's own Skip SSL and CA certificate. `false` skips the check for every cluster. |
| `ARTIFACT_HUB_VERIFY_TLS` | `true` | Checks the certificates of Artifact Hub and of the repositories its packages name. Chart value: `console.artifactHubVerifyTLS`. |
| `DB_SSL_MODE` | from the bound service | With a bound database service, unset follows the TLS setting in the service's address. `disable` turns TLS off. |

With a local admin user, the chart sets `SKIP_SSL_VALIDATION` to `true`. Set
`console.localAdminSkipSSLValidation=false` to check certificates.

In the BOSH release, the `stratos_ui.backend.ca_cert` property makes the
frontend check the backend's certificate, and `stratos_ui.backend.ca_cert_name`
sets the name that certificate must carry. Without them it is not checked.

## Encryption key

| Setting | Default | What it does |
|---------|---------|--------------|
| `ENCRYPTION_KEY` | see below | 64 hexadecimal characters that encrypt the tokens and secrets in the database. Make one with `openssl rand -hex 32`. |
| `ENCRYPTION_KEY_GENERATE` | `true` | `false` stops the console from making a key itself, so it does not start without one. |

With a local SQLite database and no key, the console makes one on first start
and keeps it beside the database in `console-encryption.key`. An external
database always needs its own `ENCRYPTION_KEY`. Keep the key for as long as you
keep the database: changing it makes the stored tokens and secrets unreadable.

## Sign-in and sessions

| Setting | Default | What it does |
|---------|---------|--------------|
| `CONSOLE_ADMIN_SCOPE` | set during setup | The scope that makes a user a Stratos administrator. Scopes are compared by whole name, and you can list several, separated by commas. |
| `LOGIN_RATE_LIMIT_ATTEMPTS` | `10` | Sign-in attempts one client address can make in the time window. More get a 429. Chart value: `console.loginRateLimitAttempts`. |
| `LOGIN_RATE_LIMIT_WINDOW_IN_SECS` | `60` | The time window. Chart value: `console.loginRateLimitWindowInSecs`. |
| `LOCAL_SESSION_MAX_AGE` | `0` | Seconds a local user stays signed in, counted from sign-in. `0` means no limit. |
| `PASSWORD_HASH_CONCURRENCY` | `4` | Password checks that run at once. More wait their turn. |
| `UAA_TOKEN_KEYS_CACHE_TTL_IN_SECS` | `3600` | How long the UAA's signing keys are used before they are read again. |
| `UAA_TOKEN_KEYS_REFRESH_INTERVAL_IN_SECS` | `30` | The shortest time between two reads of one UAA's keys. |
| `UAA_TOKEN_CLOCK_SKEW_IN_SECS` | `60` | The clock difference allowed when a token's lifetime is checked. |

Where Cloud Foundry's administrator scope `cloud_controller.admin` is the admin
scope, `cloud_controller.admin_read_only` also makes a user a Stratos
administrator.

### Token signatures

Stratos checks the signature of every token a UAA gives it, with the keys that
UAA publishes at `/token_keys`. There is no setting to turn this off.

- The first sign-in after the console restarts needs the UAA to be reachable.
  After that, the keys already read carry the console through a short outage.
- If the UAA's keys are rotated, the console reads the new ones by itself.
- A UAA that signs with a symmetric key must let the Stratos client read that
  key, which normally needs the `uaa.resource` authority. Otherwise sign-in is
  refused.

## Requests through the console

| Setting | Default | What it does |
|---------|---------|--------------|
| `PROXY_MAX_REQUEST_BODY_BYTES` | `536870912` (512 MiB) | Largest request body sent on to an endpoint. |
| `PROXY_MAX_RESPONSE_BODY_BYTES` | `536870912` (512 MiB) | Largest response read from an endpoint. |
| `PROXY_MAX_ENDPOINTS_PER_REQUEST` | `100` | Endpoints that one request can name. |
| `PROXY_EXTRA_RESPONSE_CONTENT_TYPES` | empty | More media types, separated by commas, that a response opened directly through the console keeps. Types a browser shows as a page, such as HTML and XML, are otherwise sent as `application/octet-stream`. |
| `API_MAX_JSON_BODY_BYTES` | `4194304` (4 MiB) | Largest JSON body on the console's own API. |
| `API_HOST_OVERRIDES` | `autoscaler` | Host labels, separated by commas, that a request can put in front of an endpoint's domain. Chart value: `console.apiHostOverrides`. |
| `CONSOLE_WS_MAX_MESSAGE_BYTES` | `1048576` (1 MiB) | Largest message on the Kubernetes Terminal and application SSH connections. |
| `CONSOLE_CSP_FORWARD_MAX_CONCURRENT` | `16` | Content Security Policy reports sent to the collector at once. More are logged but not sent. |

## Cloud Foundry lists and jobs

| Setting | Default | What it does |
|---------|---------|--------------|
| `STRATOS_CF_MAX_PAGES` | `2000` | Most pages read for one list. An endpoint that reports more gives an error. |
| `STRATOS_CF_MAX_STATS_APPS` | `200` | Applications in one request for statistics. |
| `ASYNC_JOB_TRACKING_MAX_JOBS` | `5000` | Background operations started by another backend instance that this one follows. |
| `ASYNC_JOB_TRACKING_MAX_JOBS_PER_USER` | `500` | The same, for one user. |

## Deploying applications

| Setting | Default | What it does |
|---------|---------|--------------|
| `CF_PUSH_MAX_MESSAGE_BYTES` | `536870912` (512 MiB) | Largest single file. |
| `CF_PUSH_MAX_FILES` | `50000` | Files, or entries in an archive, in one push. |
| `CF_PUSH_MAX_BYTES` | `2147483648` (2 GiB) | Total size of one push. |
| `CF_PUSH_UPLOAD_TIMEOUT_MINS` | `60` | Minutes an upload can take. |
| `CF_PUSH_GIT_TIMEOUT_MINS` | `10` | Minutes each Git command can take. |
| `CF_PUSH_GIT_MAX_REDIRECTS` | `5` | Redirects of a repository address that are followed. |
| `GIT_CLONE_ALLOWED_SCHEMES` | `http,https` | Address schemes a repository can use. Chart value: `console.gitCloneAllowedSchemes`. |

## Helm

| Setting | Default | What it does |
|---------|---------|--------------|
| `HELM_MAX_INDEX_BYTES` | `134217728` (128 MiB) | Largest repository index. |
| `HELM_MAX_CHART_BYTES` | `268435456` (256 MiB) | Largest chart download. |
| `HELM_MAX_CHART_FILE_BYTES` | `33554432` (32 MiB) | Largest file read from a chart, such as its README. |
| `HELM_MAX_ICON_BYTES` | `16777216` (16 MiB) | Largest chart icon. |
| `HELM_ICON_CONTENT_TYPES` | PNG, JPEG, GIF, WebP, ICO, BMP, SVG | Media types of the icons that are shown, separated by commas, for example `image/png,image/jpeg`. Other charts get the placeholder icon. |
| `HELM_SYNC_QUEUE_SIZE` | `100` | Repository syncs that can wait their turn. |
| `HELM_MAX_RELEASE_BYTES` | `67108864` (64 MiB) | Largest unpacked Helm release that is read. A larger one is shown as unreadable. |
| `HELM_MAX_CONCURRENT_RENDERS` | `4` | Installs and upgrades that run at once. More get a 503. |

## Kubernetes

| Setting | Default | What it does |
|---------|---------|--------------|
| `KUBERNETES_DASHBOARD_NAMESPACE` | `kubernetes-dashboard` | The only namespace where Stratos looks for the Kubernetes Dashboard. |
| `KUBE_TERMINAL_MAX_PODS` | `50` | Kubernetes Terminals open at once, for all users. |
| `KUBE_TERMINAL_MAX_PODS_PER_USER` | `5` | Kubernetes Terminals one user can have open. |

These are set in the chart:

| Chart value | Default | What it does |
|-------------|---------|--------------|
| `console.terminal.resources` | requests 50m CPU and 64Mi, limits 500m CPU and 512Mi | Resources of each Kubernetes Terminal pod. `null` gives none. |
| `console.terminalNetworkPolicy.enabled` | `false` | Adds a NetworkPolicy for Kubernetes Terminal pods. |
| `console.terminalNetworkPolicy.egressBlockedCIDRs` | `169.254.0.0/16` | Addresses those pods cannot reach when the policy is on. |
| `console.analyzersNetworkPolicy.enabled` | `false` | Lets only the console connect to the analyzers. |
| `analyzerLimits.ANALYSIS_MAX_CONCURRENT_JOBS` | `8` | Analyses that run at once. More get a 429. |
| `analyzerLimits.ANALYSIS_JOB_TIMEOUT_MINS` | `30` | Minutes an analysis can run before it is stopped. |
| `console.analyzersUseServiceAccount` | `false` | Gives the analyzers a service account token. |
| `console.encryptionKey` | made by the chart | Key that encrypts endpoint tokens in the database, 64 hexadecimal characters. |
| `console.service.ingress.sslRedirect` | `true` | Redirects HTTP to HTTPS at the ingress. |
