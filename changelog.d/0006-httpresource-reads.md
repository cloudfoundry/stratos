[Maintainability]
- Seven reads use `httpResource` instead of hand-written subscriptions:
  the EULA page, the help side panel, the Kubernetes analyzer
  description, the Kubernetes dashboard status, the user profile, the
  route step's domains in Create Application, and the Helm chart values
  editor's schema and values. The new application route step now reads
  the organization's domains when the Cloud Foundry or organization
  changes, not on each change of the application name.
