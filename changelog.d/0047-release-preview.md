[Chores]
- `make -n publish` shows the release it would create. Before, it created the release.
- `make deploy website cf` and `make deploy website pages` honor `DRYRUN=yes`: they print the push and do not run it.
- Dependabot no longer offers sass 2. Angular builds the styles with its own sass 1, and vite does not support sass 2 yet.
- Dependabot no longer offers new minor versions of the Kubernetes Go modules. Helm 3.22 does not compile with 0.38, so they move by hand, together with Helm.
