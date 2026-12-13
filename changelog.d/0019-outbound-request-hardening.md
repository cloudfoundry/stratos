[Breaking Changes]
- Requests to Artifact Hub and to the Helm repositories its packages name now verify TLS certificates by default. Set `ARTIFACT_HUB_VERIFY_TLS=false` (Helm: `console.artifactHubVerifyTLS: false`) to restore the previous behaviour.

[BugFixes]
- Jetstream now stops following redirects to a different host when it calls an endpoint, and refuses unspecified and multicast addresses for caller-supplied URLs.
- The `x-cap-api-host` header accepts only the hosts listed in the new `API_HOST_OVERRIDES` setting (default `autoscaler`).
- Git deployments clone only over the schemes in the new `GIT_CLONE_ALLOWED_SCHEMES` setting (default `http,https`), refuse loopback and link-local hosts, and send an endpoint's credentials only to that endpoint's host.
- The console's own client secret is no longer copied onto endpoints created or edited by non-administrators.
- OIDC issuers from a kubeconfig must be https and not a loopback or link-local address, and a refresh no longer sends the endpoint's client credentials to them; refreshed OIDC tokens are saved to the row's owner.
- Background token refresh runs only for OAuth2 tokens, and non-administrators can no longer use the generic proxy on shared metrics endpoints.
- The Helm repository index named by Artifact Hub package data is no longer fetched from loopback or link-local addresses.
