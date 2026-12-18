#!/usr/bin/env bash
# Builds the Kubernetes terminal image and checks that the shell the backend
# opens finds helm and the kubectl nearest the cluster's version. CI runs
# this; it needs only Docker.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE=stratos-kube-terminal-check
trap 'docker image rm -f "${IMAGE}" >/dev/null 2>&1 || true' EXIT
docker build -q -t "${IMAGE}" -f "${DIR}/Dockerfile.kubeterminal" "${DIR}" >/dev/null

# The backend sets K8S_VERSION to the cluster's major.minor and runs /bin/bash.
expect() {
  local got
  got=$(docker run --rm -e K8S_VERSION="$1" "${IMAGE}" /bin/bash -ic \
    'kubectl version --client -o json' 2>/dev/null | grep -o '"gitVersion": *"v[0-9]*\.[0-9]*' | grep -o '[0-9]*\.[0-9]*$')
  if [ "${got}" != "$2" ]; then
    echo "K8S_VERSION='$1': kubectl ${got:-missing}, expected $2" >&2
    exit 1
  fi
  echo "K8S_VERSION='$1': kubectl $2"
}
expect "" 1.38
expect 1.30 1.35
expect 1.34 1.35
expect 1.36 1.37
expect 1.37 1.37
expect 1.40 1.38

docker run --rm "${IMAGE}" /bin/bash -ic 'helm version --short' 2>/dev/null | tail -1
[ "$(docker run --rm "${IMAGE}" id -u)" = 2000 ]
