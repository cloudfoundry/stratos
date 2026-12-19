[Features]
- The Helm chart runs in namespaces that enforce the "restricted" Pod Security
  Standard. The console, the built-in database, the analyzers and the Kubernetes
  Terminals run without root and without extra privileges.
- The Helm chart sets startup and liveness probes and a resource request for the
  console (`console.resources`). Kubernetes restarts a console that stops
  answering, but not one that only lost its database.
