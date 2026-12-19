#!/usr/bin/env bash
# Builds the analyzers image and runs popeye and kube-score from it against a
# throwaway kind cluster, through the same API calls the console makes. Checks
# that the reports have the fields the report viewers read. CI runs this; it
# needs Docker, kind, kubectl, curl and jq.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${DIR}/../../../../.." && pwd)"
NODE=$(sed -n 's/^FROM \(.*\) AS kubernetes-.*$/\1/p' "${ROOT}/deploy/kubernetes/test-images/Dockerfile" | tail -1)
NAME=stratos-analyzers-check
umask 077
TMP="$(mktemp -d)"
export KUBECONFIG="${TMP}/kubeconfig" # never the user's own

finish() {
  local code=$?
  if [ "${code}" -ne 0 ]; then docker logs --tail 40 "${NAME}" 2>&1 || true; fi
  docker rm -f "${NAME}" >/dev/null 2>&1 || true
  kind delete cluster --name "${NAME}" >/dev/null 2>&1 || true
  docker image rm -f "${NAME}" >/dev/null 2>&1 || true
  rm -rf "${TMP}"
}
trap finish EXIT
fail() { echo "$*" >&2; exit 1; }

echo "== build the image and create a cluster"
docker build -q -t "${NAME}" "${DIR}" >/dev/null &
BUILD=$!
kind create cluster --name "${NAME}" --image "${NODE}" --wait 120s >/dev/null 2>&1 || fail "could not create the cluster"
wait "${BUILD}" || fail "could not build the image"
# web gives both tools something to report; nothing has no pods, which popeye
# reports as an error
kubectl create namespace demo >/dev/null
kubectl -n demo create deployment web --image=registry.k8s.io/pause:latest >/dev/null
kubectl -n demo create service clusterip nothing --tcp=80 >/dev/null
kubectl -n demo rollout status deployment/web --timeout=120s >/dev/null

# The restrictions the Helm chart sets, and no writable folders but two.
docker run -d --name "${NAME}" --network kind -p 127.0.0.1::8090 \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:mode=1777 --tmpfs /reports:uid=2000,gid=2000 "${NAME}" >/dev/null
[ "$(docker exec "${NAME}" id -u)" = 2000 ] || fail "the image does not run as user 2000"
API="http://$(docker port "${NAME}" 8090/tcp)/api/v1"
curl -fsS --retry 20 --retry-delay 1 --retry-all-errors -o /dev/null "${API}/ping"

# analyze ANALYZER ID NAMESPACE KUBECONFIG: prints how the analysis ended
analyze() {
  local status
  curl -fsS -o /dev/null -H "X-Stratos-Analaysis-ID: user/endpoint/$2" \
    -F "kubeconfig=<$4;headers=\"Content-ID: kubeconfig\"" \
    -F "body={\"namespace\":\"$3\"};headers=\"Content-ID: body\"" \
    -F "job={\"id\":\"$2\"};headers=\"Content-ID: job\"" "${API}/run/$1"
  for _ in $(seq 120); do
    status=$(curl -fsS -d "[\"$2\"]" "${API}/status" | jq -r ".\"$2\".status")
    if [ "${status}" != running ]; then break; fi
    sleep 1
  done
  echo "${status}"
}
report() { curl -fsS "${API}/report/user/endpoint/$1/report.json"; }

kind get kubeconfig --internal --name "${NAME}" > "${TMP}/cluster"
sed 's#server: .*#server: https://127.0.0.1:1#' "${TMP}/cluster" > "${TMP}/unreachable"

for ns in demo ""; do
  scope="${ns:-the cluster}"
  echo "== popeye: ${scope}"
  [ "$(analyze popeye "popeye-${ns}" "${ns}" "${TMP}/cluster")" = completed ] || fail "popeye did not finish"
  report "popeye-${ns}" > "${TMP}/popeye.json"
  jq -e '.popeye | (.score | type) == "number" and (.grade | type) == "string"
    and (.sections | all(.linter and (.tally | has("ok") and has("info") and has("warning") and has("error") and has("score"))))
    and any(.sections[]; .linter == "deployments" and any(.issues["demo/web"][]; .level == 2 and .message))
    and any(.sections[]; .linter == "services" and any(.issues["demo/nothing"][]; .level == 3))' \
    "${TMP}/popeye.json" >/dev/null || fail "popeye's report is not what the viewer reads"

  echo "== kube-score: ${scope}"
  [ "$(analyze kube-score "score-${ns}" "${ns}" "${TMP}/cluster")" = completed ] || fail "kube-score did not finish"
  report "score-${ns}" > "${TMP}/score.json"
  jq -e '.[] | select(.object_name == "Deployment/apps/v1/demo/web") | .type_meta.kind == "Deployment"
    and .object_meta.namespace == "demo" and .object_meta.name == "web"
    and any(.checks[]; .grade == 1 and (.skipped | not) and .check.name and .comments[0].summary)' \
    "${TMP}/score.json" >/dev/null || fail "kube-score's report is not what the viewer reads"
done

echo "== a cluster that does not answer"
for analyzer in popeye kube-score; do
  [ "$(analyze "${analyzer}" "unreachable-${analyzer}" "" "${TMP}/unreachable")" = error ] ||
    fail "${analyzer} did not report an error"
done
echo "The analyzers image works"
