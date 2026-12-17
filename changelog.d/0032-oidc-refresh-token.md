[BugFixes]
- Kubernetes endpoints connected with OIDC: when a token expires, resource requests now refresh it with the ID token, at the token endpoint the identity provider publishes. Before, the access token was saved instead, which the cluster refuses unless the provider (such as Dex) issues it for the same client, and the refresh itself failed with a provider whose token endpoint is not `<issuer>/token` (such as Keycloak).
- Several requests that find the same OIDC token expired now refresh it once. Before, all but one failed with a provider that accepts each refresh token only once.
- A token whose claims hold characters outside ASCII, such as an accented name, can be read.
