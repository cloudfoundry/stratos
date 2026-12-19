[BugFixes]
- Two releases of the Helm chart can run in one namespace. Their deployments,
  service accounts, roles and image pull secrets had the same names.
- A console no longer deletes the Kubernetes Terminals of another console in the
  same namespace, or counts them toward its own limits.
- The chart values `console.statefulSetAnnotations` and
  `console.statefulSetExtraLabels` are gone. Nothing has read them since the
  console became a Deployment.
