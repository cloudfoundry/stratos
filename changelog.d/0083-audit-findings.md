[BugFixes]
- SSH to an application works for a Cloud Foundry endpoint that has its own CA
  certificate. Two of its requests ignored that certificate.
- The client secret of a Kubernetes endpoint connected with an OIDC kubeconfig
  is stored encrypted, like the tokens. One saved earlier is encrypted the
  first time it is read.
- The analyzers container keeps the kubeconfig and the reports readable only
  for its own user, and removes the kubeconfig when it refuses a request.
- The Kubernetes terminal limits the window size it passes on, as SSH to an
  application does.

[Maintainability]
- `make audit` leaves out two checks that only gave false alarms: gosec's search
  for credentials by name (gitleaks looks for real ones), and zizmor's cache
  check for the workflows that publish nothing.
