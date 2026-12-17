[BugFixes]
- Helm chart: with `console.service.ingress.enabled: true` the chart installs on Kubernetes 1.22 and later. It asked for an Ingress API version that Kubernetes 1.22 removed; it now uses `networking.k8s.io/v1` from Kubernetes 1.19 on, and the older versions before that.

[Chores]
- The Helm chart's unit tests pass again and run on every pull request that changes the chart.
