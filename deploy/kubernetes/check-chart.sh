#!/usr/bin/env bash
# Checks the Helm chart: its unit tests, and that each supported Kubernetes
# release still has every API version and field that the chart and the examples
# in its documentation use. CI runs this; it needs only Docker, and network
# access for the Kubernetes schemas.
set -euo pipefail

# The oldest release the chart is meant for, then the ones Kubernetes supports
# (https://kubernetes.io/releases/). When one comes out, add it; when support
# for one ends, remove it.
KUBE_VERSIONS=(1.30.0 1.35.0 1.36.0 1.37.0 1.38.0)

HELM_IMAGE=helmunittest/helm-unittest:4.3.2-1.3.0@sha256:417b0cd795f7448a0489d4434997b032074a8c89268abc35f37a334621dd224e
KUBECONFORM_IMAGE=ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e

CHART="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/console"

# Root, because the tool creates a folder for snapshots next to the tests and
# its own user cannot write to a checkout on Linux.
echo "== Unit tests"
docker run --rm --user 0 --network none -v "${CHART}:/apps" "${HELM_IMAGE}" .

render() {
  docker run --rm --network none -v "${CHART}:/apps:ro" --entrypoint helm "${HELM_IMAGE}" template stratos . "$@"
}

validate() {
  docker run --rm -i "${KUBECONFORM_IMAGE}" -strict -summary -kubernetes-version "$1" -
}

# The code blocks that hold a Kubernetes resource, as one YAML stream.
examples() {
  awk '/^```/ { if (inside && block ~ /(^|\n)apiVersion:/) print "---\n" block; inside = !inside; block = ""; next }
       inside { block = block $0 "\n" }' "${CHART}/README.md" "${CHART}"/../../../docs/deploy/kubernetes/*.md
}

failed=0
for version in "${KUBE_VERSIONS[@]}"; do
  for values in values.yaml tests/all-options-values.yaml; do
    echo "== Kubernetes ${version}, ${values}"
    render --kube-version "${version}" --values "${values}" | validate "${version}" || failed=1
  done
  echo "== Kubernetes ${version}, documentation examples"
  examples | validate "${version}" || failed=1
done
exit "${failed}"
