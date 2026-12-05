[Chores]
- Unit test runs no longer print the branding service's "Could not load
  company-config.json" fallback lines (77 per run in CI):
  - Six Kubernetes specs gave their components an HTTP client that
    could not send: an abstract `HttpHandler`, or an empty array
    registered as an interceptor. Every request failed at once, and the
    branding service logged its fallback. The specs now use the
    workspace's testing backend, which holds requests.
  - The branding service's two specs answer the config files with 404
    on purpose. They now keep those lines, and the "Invalid theme JSON"
    error, out of the output, and the fallback test checks that both
    warnings are logged.
