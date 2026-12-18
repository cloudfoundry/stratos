[Chores]
- A pull request that changes the Helm chart, the all-in-one image or the database code installs the chart in a throwaway cluster on Kubernetes 1.35 and 1.37: with the built-in PostgreSQL through an upgrade, and with an external MySQL through a reinstall. `deploy/kubernetes/check-install.sh` runs the same test locally. Dependabot updates the images these checks use.
