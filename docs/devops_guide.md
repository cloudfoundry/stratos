# DevOps Deployment Guide

Comprehensive guide for deploying and operating Stratos in production environments.

---

## 🎯 Overview

This guide covers:
- Container deployment (Docker, Kubernetes)
- Configuration management
- Monitoring and observability
- Backup and recovery
- Scaling strategies
- Troubleshooting

---

## 🐳 Docker Deployment

### Quick Start (All-in-One)

**Single Container Deployment:**
```bash
# Pull latest image
docker pull ghcr.io/cloudfoundry/stratos:latest

# Run with default settings
docker run -d \
  --name stratos \
  -p 5443:5443 \
  ghcr.io/cloudfoundry/stratos:latest

# Access at https://localhost:5443
```

The setup page asks for a token, which the container writes to its log. See
[All-in-One](deploy/all-in-one.md) for a local account and for keeping the
database when the container is replaced.

Stratos has one image for the API server and the web application. There are no
separate `stratos-ui` and `stratos-backend` images.

---

## ☸️ Kubernetes Deployment

Install with the Helm chart: see the [installation guide](deploy/kubernetes/install.md)
for the requirements, all settings, upgrades, ingress, certificates and an
external database. The examples in this guide use the release name `my-console`
and the namespace `console`.

```bash
# Check the release and its pods
helm status my-console -n console
kubectl -n console get pods,services,ingress

# Follow the log of the console
kubectl -n console logs deployment/my-console-console -f
```

Upgrade to a chosen version, and go back if needed:

```bash
helm upgrade my-console oci://ghcr.io/cloudfoundry/stratos/charts/console \
  --namespace console \
  --version 5.8.0 \
  --values values.yaml \
  --wait

helm rollback my-console -n console
```

Make a [backup](#-backup-and-recovery) first: a rollback restores the Kubernetes
resources, not the database.

---

## ⚙️ Configuration Management

### Environment Variables

The server reads these from the environment or from its `config.properties` file:

```bash
# Database: pgsql, mysql or sqlite
DATABASE_PROVIDER=pgsql
DB_HOST=localhost
DB_PORT=5432
DB_USER=stratos
DB_DATABASE_NAME=stratosdb
DB_SSL_MODE=require

# Sign-in
UAA_ENDPOINT=https://uaa.example.com
CONSOLE_ADMIN_SCOPE=stratos.admin
SSO_LOGIN=false

# Cloud Foundry endpoint to register at the start
AUTO_REG_CF_URL=https://api.cf.example.com

# Logging
LOG_LEVEL=info
LOG_TO_JSON=true
```

Three more hold secrets: `DB_PASSWORD`, `SESSION_STORE_SECRET` and
`ENCRYPTION_KEY`. Set them from the secret store of your platform.

[Security Settings and Limits](advanced/settings.md) describes the settings for
certificates, sign-in, keys and size limits. `src/jetstream/config.example` in the
repository shows a full file.

On Kubernetes, set these with the [values of the Helm chart](deploy/kubernetes/install.md#helm-chart-configuration).

To change the title, the logo and the colors, see [How to Rebrand](branding-architecture.md#how-to-rebrand).

---

## 🔐 Security Hardening

### Pre-deployment audit

Before promoting a build to a production environment, run the audit
verbs from the source tree to inventory known CVEs in shipped
dependencies:

```bash
make audit summary     # high/moderate/low totals — fast triage
make audit             # full output: bun audit + gosec + trivy + govulncheck
make outdated          # direct deps with available upgrades
make deps dependabot   # open dependency PRs awaiting review (requires gh)
```

`make audit` does not gate the build — it surfaces findings for
operator judgement. Track which CVEs are reachable vs. transitive,
which fixes are available upstream, and which need a workstream
ticket. See `developer-environment.md` for tool installation.

### TLS/SSL Configuration

**Generate Certificates:**
```bash
# Self-signed (development only). subjectAltName is required — browsers
# ignore CN and reject a certificate without it.
openssl req -x509 -newkey rsa:4096 \
  -keyout key.pem -out cert.pem \
  -days 365 -nodes \
  -subj "/CN=stratos.example.com" \
  -addext "subjectAltName=DNS:stratos.example.com" \
  -addext "extendedKeyUsage=serverAuth"

# Production: Use cert-manager with Let's Encrypt
```

**Certificate for the ingress from cert-manager:**
```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: stratos-tls
  namespace: console
spec:
  secretName: stratos-tls
  issuerRef:
    name: letsencrypt-prod
    kind: ClusterIssuer
  dnsNames:
    - stratos.example.com
```

Give the name of the secret to the chart in `console.service.ingress.secretName`.

### Pod Security Standards

The pods that the chart makes run as a normal user and meet the `restricted`
[Pod Security Standard](https://kubernetes.io/docs/concepts/security/pod-security-standards/).
To have the cluster enforce it:

```bash
kubectl label namespace console pod-security.kubernetes.io/enforce=restricted
```

---

## 📊 Monitoring and Observability

Stratos has no metrics endpoint of its own. Watch its health checks, its log, and
the metrics that your platform collects for its containers.

### Logging

**FluentD Configuration:**
```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: fluentd-config
data:
  fluent.conf: |
    <source>
      @type tail
      path /var/log/containers/stratos*.log
      pos_file /var/log/fluentd-stratos.pos
      tag stratos.*
      <parse>
        @type json
        time_key time
        time_format %Y-%m-%dT%H:%M:%S.%NZ
      </parse>
    </source>

    <filter stratos.**>
      @type parser
      key_name log
      <parse>
        @type json
      </parse>
    </filter>

    <match stratos.**>
      @type elasticsearch
      host elasticsearch
      port 9200
      index_name stratos
      type_name _doc
    </match>
```

### Health Checks

The Helm chart sets up its probes with these two paths:

| Path | Use |
|---|---|
| `/healthz` | Liveness: whether to restart the server |
| `/pp/v1/ping` | Readiness: whether to send requests to the server |

---

## 💾 Backup and Recovery

These commands are for the Helm chart with its built-in PostgreSQL. Back up an
external database with the tools of its provider.

A backup needs two parts. The database holds the endpoint tokens encrypted, and
the secret `my-console-key` holds the key that reads them.

### Backup

```bash
umask 077

# The database
kubectl -n console exec deployment/my-console-db -- \
  sh -c 'pg_dump --clean --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  | gzip > stratos-db.sql.gz

# The encryption key. Keep this file as safe as a password.
kubectl -n console get secret my-console-key -o yaml > stratos-key.yaml
```

### Restore

Restore into a release with the same name, in a namespace with the same name. On a
new cluster, or when the namespace is gone, put the key back first, so that the
chart uses it and does not make a new one:

```bash
kubectl create namespace console
kubectl apply -f stratos-key.yaml
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace console --values values.yaml --wait
```

Then restore the database:

```bash
# 1. Stop the console
kubectl -n console scale deployment my-console-console --replicas=0

# 2. Restore the database
gunzip < stratos-db.sql.gz | kubectl -n console exec -i deployment/my-console-db -- \
  sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$POSTGRES_DB"'

# 3. Start the console
kubectl -n console scale deployment my-console-console --replicas=1
kubectl -n console rollout status deployment my-console-console
```

To copy only the endpoints, use **Backup/Restore Endpoints** on the Endpoints
page of the console.

---

## 📈 Scaling Strategies

Run more than one console pod with `console.replicaCount`. Keep the number in your
values file: the next `helm upgrade` sets it again.

```bash
helm upgrade my-console oci://ghcr.io/cloudfoundry/stratos/charts/console \
  --namespace console --version 5.8.0 --values values.yaml --set console.replicaCount=2
```

The built-in database is a single pod. For a database that survives the loss of
a node, use an [external one](deploy/kubernetes/install.md#using-an-external-database).

---

## 🔧 Troubleshooting

See [troubleshooting.md](deploy/troubleshooting.md) for detailed troubleshooting guide.

**Quick Diagnostics:**
```bash
# Check pod status
kubectl -n console get pods

# View logs
kubectl -n console logs deployment/my-console-console --tail=100
kubectl -n console logs deployment/my-console-db --tail=100

# Describe the pods
kubectl -n console describe pods -l app.kubernetes.io/instance=my-console

# Check events
kubectl -n console get events --sort-by='.lastTimestamp'

# Reach the console without the ingress: https://localhost:8443
kubectl -n console port-forward service/my-console-ui-ext 8443:443
```

---

## 📞 Support and Resources

### Documentation
- [Official Docs](https://cloudfoundry.github.io/stratos/docs/)
- [Helm Chart](https://github.com/cloudfoundry/stratos/tree/main/deploy/kubernetes)
- [Troubleshooting Guide](deploy/troubleshooting.md)

### Community
- [GitHub Issues](https://github.com/cloudfoundry/stratos/issues)
- [GitHub Discussions](https://github.com/cloudfoundry/stratos/discussions)

---

**Last Updated:** 2025-11-06
**Version:** 1.0.0
**Maintained By:** DevOps Team
