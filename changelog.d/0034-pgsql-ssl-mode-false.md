[BugFixes]
- A PostgreSQL database set with `DB_SSL_MODE=false` is read as `disable`. Before, Stratos stopped at start with "invalid SSL mode: false". The Helm chart sends `false` unless `mariadb.tls` is set, so the chart could not start with an external PostgreSQL database.
