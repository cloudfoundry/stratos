#!/usr/bin/env bash
# Builds the all-in-one image from placeholder files and checks that it holds
# the programs the backend runs. CI runs this; it needs only Docker.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE=stratos-aio-check
CONTEXT="$(mktemp -d)"
trap 'rm -rf "${CONTEXT}"; docker image rm -f "${IMAGE}" >/dev/null 2>&1 || true' EXIT

# The Dockerfile only copies these, so empty ones are enough to build it.
touch "${CONTEXT}/jetstream-linux-$(docker version -f '{{.Server.Arch}}')" \
  "${CONTEXT}/plugins.yaml" "${CONTEXT}/config.properties"
mkdir "${CONTEXT}/ui" "${CONTEXT}/templates"

docker build -q -t "${IMAGE}" -f "${DIR}/Dockerfile" "${CONTEXT}" >/dev/null

# Deploying an application from a Git repository clones it with git.
docker run --rm --entrypoint git "${IMAGE}" --version
