[Features]
- The Kubernetes terminal image carries kubectl 1.35, 1.37 and 1.38 (was 1.14 to 1.19) and Helm 4.3 (was 3.3), and the terminal uses the kubectl nearest the cluster's version. Before, any cluster newer than 1.19 got kubectl 1.19, which is outside kubectl's supported version skew. The image is built on Alpine 3.25 for amd64 and arm64 and runs as user 2000.

[Chores]
- Dependabot updates the base and tool images of the all-in-one and Kubernetes terminal images, and limits kubectl to patch releases. Pull requests that change the terminal image build and check it on amd64 and arm64; `deploy/containers/kube-terminal/check-image.sh` runs the same check locally. The chart check fails if a supported Kubernetes release has no terminal kubectl within one minor version, or if the chart's floor is not the oldest release checked.
