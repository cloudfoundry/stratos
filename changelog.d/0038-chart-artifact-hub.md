[BugFixes]
- The Helm chart's `values.yaml` listed `console.artifactHubEnabled`, which had
  no effect. It now lists the setting that works, `console.artifactHubDisabled`.
