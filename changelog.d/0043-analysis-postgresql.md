[BugFixes]
- Kubernetes analyses work when the console uses PostgreSQL, the Helm chart's default database. Starting one failed, because PostgreSQL refused the statement that saves how the run ended.
