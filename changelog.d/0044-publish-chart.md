[Features]
- Each release publishes the Helm chart, at `oci://ghcr.io/cloudfoundry/stratos/charts/console`, and the images it runs, `ghcr.io/cloudfoundry/stratos/kube-terminal` and `ghcr.io/cloudfoundry/stratos/analyzers`, for amd64 and arm64. The chart has the version of the release and runs the images of that version. It is published only after it installs on the oldest and newest Kubernetes releases that it is tested with.

[BugFixes]
- A maintenance release no longer moves the `latest` tag of the all-in-one image back to an older version.
