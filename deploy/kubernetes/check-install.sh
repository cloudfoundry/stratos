#!/usr/bin/env bash
# Installs the Helm chart in a throwaway kind cluster and checks that a release
# works and keeps its data: "builtin" with the built-in PostgreSQL, through an
# upgrade, and "external" with an external MySQL, through a removal and
# reinstall. Both run at the same time in one namespace, which refuses pods
# that do not meet the "restricted" Pod Security Standard.
#
#   check-install.sh 1.35|1.37 [IMAGE|CHART.tgz]
#
# Without IMAGE it builds the all-in-one image from this checkout, with a
# placeholder for the UI. CHART.tgz is a packaged chart: the cluster pulls the
# images that it names, without signing in, and the analyzers run as well.
# CI and releases run this; it needs Docker, kind, kubectl and helm, and Go to
# build the image.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "${DIR}/../.." && pwd)"
test_image() { sed -n "s/^FROM \(.*\) AS $1\$/\1/p" "${DIR}/test-images/Dockerfile"; }
NODE=$(test_image "kubernetes-${1:-}")
if [ -z "${NODE}" ]; then echo "usage: $0 1.35|1.37 [IMAGE|CHART.tgz]" >&2; exit 2; fi
CHART="${DIR}/console"
PACKAGED=
if [[ "${2:-}" == *.tgz ]]; then CHART="$2" PACKAGED=true; fi
CLUSTER="stratos-install-${1/./-}"
NS=consoles
TAG="install-test-$1"
IMAGE="ghcr.io/cloudfoundry/stratos:${TAG}"
umask 077
TMP="$(mktemp -d)"
export KUBECONFIG="${TMP}/kubeconfig" # never the user's own

finish() {
  local code=$?
  if [ "${code}" -ne 0 ] && [ -f "${KUBECONFIG}" ]; then
    kubectl get pods -A -o wide || true
    kubectl -n "${NS}" get events --sort-by=.lastTimestamp 2>/dev/null | tail -30 || true
    for release in builtin external; do
      kubectl -n "${NS}" logs "deploy/${release}-console" --tail=30 || true
    done
  fi
  kind delete cluster --name "${CLUSTER}" >/dev/null 2>&1 || true
  rm -rf "${TMP}"
}
trap finish EXIT

build_image() {
  local arch ui="${ROOT}/dist/frontend/browser" placeholder=
  arch=$(docker version -f '{{.Server.Arch}}')
  (cd "${ROOT}/src/jetstream" && go generate ./... &&
    GOOS=linux GOARCH="${arch}" CGO_ENABLED=0 go build -o "${ROOT}/dist/bin/jetstream-linux-${arch}")
  if [ ! -d "${ui}" ]; then
    placeholder=1
    mkdir -p "${ui}"
    echo '<!doctype html><title>Stratos</title>' > "${ui}/index.html"
  fi
  AIO_ARCH="${arch}" AIO_ARCHES="${arch}" "${ROOT}/deploy/all-in-one/stage-aio.sh" "${TAG}" >/dev/null
  if [ -n "${placeholder}" ]; then rm -r "${ui}"; fi
  docker build -q -t "${IMAGE}" -f "${ROOT}/deploy/all-in-one/Dockerfile" "${ROOT}/dist/aio-package" >/dev/null
}

openssl rand -hex 16 | tr -d '\n' > "${TMP}/admin"
mkdir "${TMP}/mysql"
openssl rand -hex 16 | tr -d '\n' | tee "${TMP}/mysql/MYSQL_PASSWORD" > "${TMP}/mysql/MYSQL_ROOT_PASSWORD"
printf console | tee "${TMP}/mysql/MYSQL_USER" > "${TMP}/mysql/MYSQL_DATABASE"
cat > "${TMP}/builtin.yaml" <<YAML
console:
  localAdminPassword: $(cat "${TMP}/admin")
  techPreview: ${PACKAGED:-false}
YAML
if [ -z "${PACKAGED}" ]; then
  printf 'consoleVersion: %s\nimagePullPolicy: IfNotPresent\n' "${TAG}" >> "${TMP}/builtin.yaml"
fi
cat "${TMP}/builtin.yaml" - > "${TMP}/external.yaml" <<YAML
database:
  external: true
  type: mysql
  host: mysql
  password: $(cat "${TMP}/mysql/MYSQL_PASSWORD")
YAML

if [ -n "${PACKAGED}" ]; then :; elif [ -n "${2:-}" ]; then docker tag "$2" "${IMAGE}"; else build_image; fi
echo "== Kubernetes $1: create the cluster"
kind create cluster --name "${CLUSTER}" --image "${NODE}" --wait 2m -q
if [ -z "${PACKAGED}" ]; then kind load docker-image "${IMAGE}" --name "${CLUSTER}" -q; fi
kubectl create namespace "${NS}" >/dev/null
kubectl label namespace "${NS}" pod-security.kubernetes.io/enforce=restricted >/dev/null

release() { # release ACTION NAME [helm arguments]
  helm "$1" "$2" "${CHART}" -n "${NS}" -f "${TMP}/$2.yaml" --wait --timeout 5m "${@:3}" >/dev/null
}

# Sets URL to the release's console, through a new port-forward.
connect() {
  local log="${TMP}/$1.forward"
  if [ -n "${FORWARD:-}" ]; then kill "${FORWARD}" 2>/dev/null || true; fi
  : > "${log}"
  kubectl -n "${NS}" port-forward "svc/$1-ui-ext" :443 > "${log}" 2>&1 &
  FORWARD=$!
  for _ in $(seq 60); do
    URL=$(sed -n 's#^Forwarding from \(127.0.0.1:[0-9]*\) .*#https://\1#p' "${log}")
    if [ -n "${URL}" ]; then return 0; fi
    sleep 0.5
  done
  cat "${log}" >&2
  return 1
}

# request RELEASE PATH [curl arguments]: prints the reply, fails on an error status
request() { curl -sSk --fail --max-time 20 -b "${TMP}/$1.jar" -c "${TMP}/$1.jar" "${@:3}" "${URL}$2"; }

sign_in() {
  rm -f "${TMP}/$1.jar"
  if request "$1" /api/v1/info >/dev/null 2>&1; then echo "$1: /info answers without a session" >&2; return 1; fi
  request "$1" /pp/v1/auth/login/uaa -H "Origin: ${URL}" \
    --data-urlencode username=admin --data-urlencode "password@${TMP}/admin" >/dev/null
  request "$1" /api/v1/info >/dev/null
}

add_key() {
  local token
  token=$(request "$1" /api/v1/auth/verify -o /dev/null -D - | tr -d '\r' | awk -F': ' 'tolower($1) == "x-xsrf-token" { print $2 }')
  request "$1" /pp/v1/api_keys -H "X-Xsrf-Token: ${token}" -H "Origin: ${URL}" --data-urlencode comment=install-test >/dev/null
}

has_key() { grep -q '"comment":"install-test"' <<< "$(request "$1" /pp/v1/api_keys)"; }

secrets() { for s in "${@:2}"; do kubectl -n "${NS}" get secret "$1-$s" -o jsonpath='{.data}'; done | cksum; }

check_builtin() {
  local before
  release install builtin
  connect builtin
  sign_in builtin
  add_key builtin
  has_key builtin
  if [ -n "${PACKAGED}" ]; then
    kubectl -n "${NS}" exec deploy/builtin-analyzers -- wget -q -O /dev/null http://127.0.0.1:8090/api/v1/ping
    echo "builtin: the analyzers answer"
  fi
  echo "builtin: installed, signed in, data written"

  before=$(secrets builtin secret db-secret key)
  release upgrade builtin --set console.backendLogLevel=debug
  [ "$(secrets builtin secret db-secret key)" = "${before}" ] || { echo "builtin: the upgrade changed a generated secret" >&2; return 1; }
  # Without its database the console is not ready, but it stays up.
  kubectl -n "${NS}" scale deploy/builtin-db --replicas=0 >/dev/null
  kubectl -n "${NS}" wait pod -l app.kubernetes.io/instance=builtin,app.kubernetes.io/component=stratos-db --for=delete --timeout 2m >/dev/null
  connect builtin
  request builtin /healthz || { echo "builtin: the console is down without its database" >&2; return 1; }
  if request builtin /pp/v1/ping >/dev/null 2>&1; then echo "builtin: the console is ready without its database" >&2; return 1; fi
  # New pods for both, so each reads its settings and data again.
  kubectl -n "${NS}" scale deploy/builtin-db --replicas=1 >/dev/null
  kubectl -n "${NS}" rollout status deploy/builtin-db --timeout 3m >/dev/null
  kubectl -n "${NS}" rollout restart deploy/builtin-console >/dev/null
  kubectl -n "${NS}" rollout status deploy/builtin-console --timeout 3m >/dev/null
  connect builtin
  request builtin /api/v1/info >/dev/null || { echo "builtin: the session did not survive the upgrade" >&2; return 1; }
  has_key builtin || { echo "builtin: the data did not survive the upgrade" >&2; return 1; }
  echo "builtin: upgraded, session and data kept"
}

check_external() {
  local before
  kubectl -n "${NS}" create secret generic mysql --from-file="${TMP}/mysql" >/dev/null
  kubectl -n "${NS}" apply -f - >/dev/null <<YAML
apiVersion: apps/v1
kind: Deployment
metadata:
  name: mysql
spec:
  selector:
    matchLabels: {app: mysql}
  template:
    metadata:
      labels: {app: mysql}
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 999
        seccompProfile: {type: RuntimeDefault}
      containers:
      - name: mysql
        image: $(test_image mysql)
        securityContext:
          allowPrivilegeEscalation: false
          capabilities: {drop: [ALL]}
        envFrom:
        - secretRef: {name: mysql}
        ports:
        - containerPort: 3306
        # Over TCP, because the server that sets up the data uses only a socket.
        readinessProbe:
          exec:
            command: [mysqladmin, ping, -h, 127.0.0.1]
          periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: mysql
spec:
  selector: {app: mysql}
  ports:
  - port: 3306
YAML
  kubectl -n "${NS}" rollout status deploy/mysql --timeout 4m >/dev/null
  release install external
  connect external
  sign_in external
  add_key external
  has_key external
  echo "external: installed, signed in, data written"

  before=$(secrets external key)
  helm uninstall external -n "${NS}" --wait >/dev/null 2>&1
  release install external
  [ "$(secrets external key)" = "${before}" ] || { echo "external: the reinstall changed the encryption key" >&2; return 1; }
  connect external
  sign_in external
  has_key external || { echo "external: the data did not survive the reinstall" >&2; return 1; }
  echo "external: removed and reinstalled, encryption key and data kept"
}

# set -e is ignored inside "a || b", so each check runs as its own job.
run() { (set -e; trap 'kill ${FORWARD:-} 2>/dev/null || true' EXIT; "$1"); }
run check_builtin & builtin=$!
run check_external & external=$!
failed=0
wait "${builtin}" || { echo "builtin: FAILED" >&2; failed=1; }
wait "${external}" || { echo "external: FAILED" >&2; failed=1; }
[ "${failed}" = 0 ] && echo "== Kubernetes $1: passed"
