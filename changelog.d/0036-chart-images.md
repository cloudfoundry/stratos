[Breaking Changes]
- The Helm chart runs the all-in-one image, `ghcr.io/cloudfoundry/stratos`, in place of separate web server and backend images, and its built-in database is PostgreSQL 19 in place of MariaDB. A release made with the 4.x chart cannot be upgraded to it: install a new one.
- Helm chart: the `mariadb.*` values are replaced by `database.*`, and the chart stops with an error if any is still set. `mariadb.database` is now `database.name`, `mariadb.userPassword` is `database.password`, and there is no root password. An external database is PostgreSQL unless `database.type` is `mysql`.
- The Helm chart serves the console over HTTPS only. `console.service.http.*`, `console.sslProtocols` and `console.sslCiphers` configured the web server container and have no effect; with an ingress, `console.service.ingress.sslRedirect` still redirects HTTP.
- Helm chart: without `console.tlsSecretName` each console pod makes its own self-signed certificate when it starts. Set it when `console.replicaCount` is more than 1.

[Features]
- Helm chart: the chart makes the encryption key itself, without the `config-init` job and its permission to write secrets. `console.encryptionKey` sets the key. `configInit.*`, `console.jobAnnotations` and `console.jobExtraLabels` have no effect any more.

[BugFixes]
- Helm chart: an upgrade keeps the generated database password and session secret. Before, each upgrade made new ones unless they were set, which signed everyone out. Tools that render the chart without reading the cluster, such as Argo CD, still have to set them.
