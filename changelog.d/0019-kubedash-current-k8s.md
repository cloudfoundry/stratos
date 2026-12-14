[BugFixes]
- The Kubernetes Dashboard opens again on clusters running Kubernetes
  1.24 or later. Create Service Account on the dashboard configuration
  page now also creates the account's token, which these clusters no
  longer make, and Stratos finds the token without the account's
  secrets list.
- Install Dashboard deploys Kubernetes Dashboard v2.7.0 instead of
  v2.0.3, whose overview page showed "Unknown error (404)" on
  Kubernetes 1.25 or later.
- Delete Dashboard also removes the cluster-wide role and role binding
  that Install Dashboard created; they were left on the cluster.
