---
title: Helm Development Guide
sidebar_label: Helm
---

The Helm chart is in `deploy/kubernetes/console`. It uses three images, which
each release builds and publishes together with the chart:

| Image | Built from |
|---|---|
| `ghcr.io/cloudfoundry/stratos` | `deploy/all-in-one/Dockerfile` |
| `ghcr.io/cloudfoundry/stratos/kube-terminal` (Tech Preview) | `deploy/containers/kube-terminal` |
| `ghcr.io/cloudfoundry/stratos/analyzers` (Tech Preview) | `src/jetstream/plugins/analysis/container` |

The built-in database uses the official PostgreSQL image.

## Checking the chart

```
deploy/kubernetes/check-chart.sh
```

This runs the chart's unit tests, and checks its resources against every
supported Kubernetes release. It needs only Docker.

```
deploy/kubernetes/check-install.sh 1.37
```

This builds the Stratos image from your checkout, installs the chart in a
throwaway [kind](https://kind.sigs.k8s.io/) cluster, and checks that the data
survives an upgrade and a reinstall. It needs Docker, kind, kubectl, Helm and Go.
Use `1.35` for the oldest supported Kubernetes release.

CI runs both when a pull request changes the chart.

## Trying your own image

The chart takes the registry, the organization and the tag of the images from
its values. Build the image and push it to a registry that your cluster can
reach, for example `docker.io/my-org/stratos:my-tag`, then install the chart from
your checkout:

```
kubectl create namespace console
helm install my-console deploy/kubernetes/console --namespace console \
  --set kube.registry.hostname=docker.io \
  --set kube.organization=my-org \
  --set consoleVersion=my-tag
```
