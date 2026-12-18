[Breaking Changes]
- The Helm chart needs Kubernetes 1.35 or later, the oldest release the Kubernetes project supports, and Helm refuses to install it on an older one. The floor rises as support for a release ends.
- The Helm chart has no PodSecurityPolicy support any more, because Kubernetes 1.25 removed that API. `console.pspEnabled`, `console.pspName`, `console.pspAnnotations` and `console.pspExtraLabels` have no effect; remove them from your values.
- The Helm chart sets the ingress class with the `ingressClassName` field, not the deprecated `kubernetes.io/ingress.class` annotation. The default is still `nginx`, but the cluster now needs an IngressClass of that name. An annotation in your own values still works.

[Features]
- Helm chart: `console.service.ingress.ingressClassName` chooses the ingress class. Set it to `""` for the cluster's default class.

[Chores]
- The Helm chart uses chart format v2, which needs Helm 3 or later.
