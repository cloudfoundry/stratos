[Features]
- The Kubernetes analyzers image runs popeye 0.22.1 (was 0.6.2), kube-score 1.20.0 (was 1.5.0) and kubectl 1.38 (was 1.16). popeye and kube-score are built from source with current libraries. The image is built on Alpine 3.25 for amd64 and arm64, runs as user 2000 and writes only to its reports and temporary folders.
- On Kubernetes, the Analyze menu of the Tech Preview offers kube-score as well as popeye. The new Helm chart value `console.analysisEngines` sets which analyzers it offers.

[BugFixes]
- A kube-score analysis of a cluster that does not answer ends in an error. Before, it finished with an empty report.
- The Analyze menu of the Kubernetes pages is no longer cut off at its left edge.
- Refresh in the list of analysis reports fetches the list again. Before, a new report showed up only after the page was reloaded.

[Chores]
- The report pages and the workload views read the reports of popeye 0.22 and the current kube-score format as well as saved older ones.
- Dependabot updates popeye, kube-score, kubectl and the base images of the analyzers image. Pull requests that change the image build it on amd64 and arm64 and run both analyzers against a kind cluster; `src/jetstream/plugins/analysis/container/check-image.sh` runs the same check locally.
