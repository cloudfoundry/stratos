[Breaking Changes]
- The Helm chart no longer creates a PodSecurityPolicy (the API was
  removed in Kubernetes 1.25). With `console.pspEnabled: true` you now
  must set `console.pspName` to a policy you provide, or the chart fails
  to render. `console.pspAnnotations` and `console.pspExtraLabels` are
  gone.
- Kubernetes Terminal pods are limited to 50 in total and 5 per user,
  and the chart gives them CPU and memory requests and limits. Change
  or remove them with `KUBE_TERMINAL_MAX_PODS`,
  `KUBE_TERMINAL_MAX_PODS_PER_USER` and `console.terminal.resources`
  (`null` for none).
- Installing or upgrading a Helm release is refused with a 503 when
  `HELM_MAX_CONCURRENT_RENDERS` (default 4) are already running, and a
  chart download over `HELM_MAX_CHART_BYTES` (default 256 MiB) fails.
  A Helm release that unzips to more than `HELM_MAX_RELEASE_BYTES`
  (default 64 MiB) is shown as unreadable.
- The Tech Preview analyzers refuse a new analysis with a 429 when
  `ANALYSIS_MAX_CONCURRENT_JOBS` (default 8) are running, and stop one
  that runs longer than `ANALYSIS_JOB_TIMEOUT_MINS` (default 30). Set
  them with the chart's new `analyzerLimits` map.

[Features]
- Optional NetworkPolicy for the Tech Preview analyzers
  (`console.analyzersNetworkPolicy.enabled`, off by default) so that
  only the console pod can reach them.
- `CONSOLE_CSP_FORWARD_MAX_CONCURRENT` (default 16) limits how many
  Content-Security-Policy reports are forwarded to the collector at once.

[BugFixes]
- Kubernetes endpoints connected with OIDC: Helm, install and dashboard
  requests now send each user's own token. Before, users of one cluster
  who shared an identity provider and client ID could be sent the first
  user's token.
- A failure while listing Helm releases on one cluster no longer ends
  the console process; that cluster shows an error instead.
- The analyzers no longer race when a status request reads a running
  job.

[Chores]
- The chart README and values file describe how the Tech Preview
  analyzers are reached: over plain HTTP inside the cluster, with no
  sign-in of their own.
