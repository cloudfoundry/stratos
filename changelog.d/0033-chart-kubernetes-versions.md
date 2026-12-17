[Chores]
- A pull request that changes the Helm chart is checked against Kubernetes 1.30 and every release that is still supported (1.35 to 1.38), so an API that Kubernetes removed is found before a release. `deploy/kubernetes/check-chart.sh` runs the same check locally.
