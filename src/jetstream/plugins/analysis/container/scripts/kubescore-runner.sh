#!/usr/bin/env bash
# FWT-923 hardening:
#   - no `bash -c "..."` with interpolated values; use a bash array so the
#     namespace is always a distinct argv element to kubectl
#   - defensive namespace validation against DNS-1123, even though the Go
#     layer in run.go already rejects bad values before the script runs
#
# KUBECONFIG is the kubeconfig path (written by the Go backend under a trusted folder)
# ANALYSIS_NAMESPACE is the target namespace (empty = --all-namespaces)

set -o pipefail

NAMESPACE="${ANALYSIS_NAMESPACE:-}"
if [ -n "$NAMESPACE" ]; then
  if ! [[ "$NAMESPACE" =~ ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$ ]]; then
    echo "Invalid namespace: $NAMESPACE" >&2
    exit 2
  fi
  NS_ARGS=(-n "$NAMESPACE")
else
  NS_ARGS=(--all-namespaces)
fi

echo "Kubescore runner..."
echo "Running report..."

# kubectl fails when any of the cluster's APIs is down, but still lists the rest
resources=$(kubectl api-resources --verbs=list --namespaced -o name)
if [ -z "$resources" ]; then
  echo "Could not list the cluster's resources" >&2
  exit 1
fi

# The report viewer reads version 1 of the JSON output
while IFS= read -r resource; do
  kubectl get "$resource" "${NS_ARGS[@]}" -oyaml
  echo ---
done <<< "$resources" | kube-score score -o json --output-version v1 - > report.json

# kube-score exits with 1 when it finds a problem in the cluster, so only a
# missing report means that it did not run
[ -s report.json ]
