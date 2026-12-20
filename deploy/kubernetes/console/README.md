# Stratos

Stratos is an Open Source Web-based Management console for Cloud Foundry. It allows users and administrators to both manage applications running in the Cloud Foundry cluster and perform cluster management tasks.

## Installation

Stratos can be installed to a Kubernetes cluster using Helm 3 or 4.

The chart needs Kubernetes 1.35 or later, the oldest release that the [Kubernetes project supports](https://kubernetes.io/releases/). Its resources are checked against every supported release, and the floor rises as support for a release ends. The Kubernetes terminal carries a kubectl within one minor version of each of them.

Ensure the [Helm](https://github.com/helm/helm) client and [kubectl](https://kubernetes.io/docs/tasks/tools/install-kubectl/) CLIs are installed.

> [!NOTE]
> The chart is published from version 5.8.0 on, and Helm installs the newest full
> release. Until 5.8.0 is released there are only test releases: add `--devel` to
> the `helm install` and `helm upgrade` commands in this document to use the
> newest of them.

The chart is at `oci://ghcr.io/cloudfoundry/stratos/charts/console`. You do not need to add a Helm repository. Each version of the chart uses the Stratos images of the same version.

To install Stratos:

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console
```

> **Note**: The first `kubectl` command will create a namespace for Stratos. The namespace must exist before you install.
We recommend installing Stratos into a separate namespace.

> **Note**: This assumes that a storage class exists in the Kubernetes cluster that has been marked as `default`. If no such storage class exists, a specific storage class needs to be specified, please see the following section *Specifying a custom Storage Class*. 

> You can change the namespace (--namespace) and the release name to values of your choice.

This will create a Stratos instance named `my-console` in a namespace called `console` in your Kubernetes cluster.

After the install, you should be able to access the Console in a web browser by following [the instructions](#accessing-the-console) below.

Advanced installation topics are covered in the the [Advanced Topics](#advanced-topics) section below.

# Helm Chart Configuration

The following table lists the configurable parameters of the Stratos Helm chart and their default values.

|Parameter|Description|Default|
|---|---|---|
|imagePullPolicy|Image pull policy|Always|
|consoleVersion|Tag of the Stratos images|the chart's appVersion|
|console.sessionStoreSecret|Secret that signs the session cookies|made by the chart|
|console.encryptionKey|Key that encrypts endpoint tokens in the database, 64 hexadecimal characters|made by the chart|
|console.ssoLogin|Whether to enable SSO Login and use the UAA Login UI instead of the built-in one|false|
|console.ssoOptions|Advanced options to customize the SSO experience||
|console.ssoAllowList|List of permitted redirect URLs for SSO authentication||
|console.backendLogLevel|Log level for backend (info, debug)|info|
|console.service.externalIPs|External IPs to add to the console service|[]|
|console.service.loadBalancerIP|IP address to assign to the load balancer for the metrics service (if supported)||
|console.service.loadBalancerSourceRanges|List of IP CIDRs allowed access to load balancer (if supported)|[]|
|console.service.type|Service type for the console (ClusterIP, NodePort, LoadBalancer, ExternalName etc)|ClusterIP|
|console.service.servicePort|Service port for the console service|443|
|console.service.externalName|External name for the console service when service type is ExternalName||
|console.service.nodePort|Node port to use for the console service when service type is NodePort or LoadBalancer||
|console.service.ingress.enabled|Enable ingress for the console service|false|
|console.service.ingress.host|Host for the ingress resource|||
|console.service.ingress.secretName|Name of an existing secret containing the TLS certificate for ingress|||
|console.templatesConfigMapName|Name of config map that provides the template files for user invitation emails||
|console.userInviteSubject|Email subject of the user invitation message||
|console.techPreview|Enable/disable Tech Preview features|false|
|console.apiKeysEnabled|Enable/disable API key-based access to Stratos API (disabled, admin_only, all_users)|admin_only|
|console.userEndpointsEnabled|Enable/disable user endpoints or let only admins view and manage user endpoints (disabled, admin_only, enabled)|disabled|
|console.ui.listMaxSize|Override the default maximum number of entities that a configured list can fetch. When a list meets this amount additional pages are not fetched||
|console.ui.listAllowLoadMaxed|If the maximum list size is met give the user the option to fetch all results|false|
|console.localAdminPassword|Use local admin user instead of UAA - set to a password to enable||
|console.tlsSecretName|Secret containing TLS certificate to use for the Console. Without it each console pod makes its own self-signed one||
|database.external|Use an external database instead of the built-in PostgreSQL|false|
|database.type|Type of the external database (pgsql, mysql)|pgsql|
|database.host|Hostname of the external database||
|database.port|Port of the external database|5432 for pgsql, 3306 for mysql|
|database.tls|TLS mode for the external database. pgsql: disable, require, verify-ca, verify-full. mysql: true, false, skip-verify, preferred|disable for pgsql, false for mysql|
|database.name|Name of the database to use|console|
|database.user|Name of the user for accessing the database|console|
|database.password|Password of the user for accessing the database. Needed for an external database. Leave blank for the built-in one to have the chart make it||
|database.persistence.size|Size of the built-in database's volume|1Gi|
|database.persistence.existingClaim|Use this volume claim for the built-in database instead of a new one||
|console.artifactHubDisabled|Disable the Helm Artifact Hub Endpoint|false|
|uaa.endpoint|URL of the UAA endpoint to authenticate with ||
|uaa.consoleClient|Client to use when authenticating with the UAA|cf|
|uaa.consoleClientSecret|Client secret to use when authenticating with the UAA||
|uaa.consoleAdminIdentifier|Scope that identifies an admin user of Stratos (e.g. cloud_controller.admin||
|uaa.skipSSLValidation|Skip SSL validation when when authenticating with the UAA|false|
|env.SMTP_AUTH|Authenticate against the SMTP server using AUTH command when Sending User Invite emails|false|
|env.SMTP_FROM_ADDRESS|From email address to use when Sending User Invite emails||
|env.SMTP_USER|User name to use for authentication when Sending User Invite emails||
|env.SMTP_PASSWORD|Password to use for authentication when Sending User Invite emails||
|env.SMTP_HOST|Server host address to use for authentication when Sending User Invite emails||
|env.SMTP_PORT|Server port to use for authentication when Sending User Invite emails||
|kube.auth|Set to "rbac" if the Kubernetes cluster supports Role-based access control|"rbac"|
|kube.organization|Registry organization to use when pulling images|cloudfoundry|
|kube.registry.hostname|Hostname of registry to use when pulling images|ghcr.io|
|kube.registry.username|Username to use when pulling images from the registry||
|kube.registry.password|Password to use when pulling images from the registry||
|console.podAnnotations|Annotations to be added to all pod resources||
|console.podExtraLabels|Additional labels to be added to all pod resources||
|console.deploymentAnnotations|Annotations to be added to all deployment resources||
|console.deploymentExtraLabels|Additional labels to be added to all deployment resources||
|console.service.annotations|Annotations to be added to all service resources||
|console.service.extraLabels|Additional labels to be added to all service resources||
|console.service.ingress.annotations|Annotations to be added to the ingress resource||
|console.service.ingress.extraLabels|Additional labels to be added to the ingress resource||
|console.nodeSelector|Node selectors to use for the console Pod||
|database.nodeSelector|Node selectors to use for the database Pod||
|console.terminal.resources|Resource requests and limits for Kubernetes Terminal pods (Tech Preview), in the Kubernetes `resources` form. Set to `null` for none (Helm merges `{}` with the defaults)|requests 50m CPU / 64Mi, limits 500m CPU / 512Mi|
|console.analysisEngines|Tech Preview analyzers offered in the Analyze menu, separated by commas: `popeye`, `kube-score`|popeye,kube-score|
|console.analyzersNetworkPolicy.enabled|Create a NetworkPolicy so the Tech Preview analyzers accept connections only from the console pod. Needs `console.techPreview` and a network plugin that enforces NetworkPolicy|false|
|analyzerLimits|Map of analyzer settings passed as environment variables, for example `ANALYSIS_MAX_CONCURRENT_JOBS` (default 8) and `ANALYSIS_JOB_TIMEOUT_MINS` (default 30)|{}|

## Tech Preview analyzers

With `console.techPreview` enabled the chart also runs the analyzers as a
separate pod, and the console reaches them over plain HTTP at
`http://<release>-analyzers:8090`. This is how the feature works today:

- The connection between the console and the analyzers is not encrypted.
  Traffic stays inside the cluster network.
- The analyzers' API has no sign-in. It is protected only by who can reach
  the pod. Set `console.analyzersNetworkPolicy.enabled` to `true` on a
  cluster that enforces NetworkPolicy to let only the console pod connect.
- Each analysis request carries a kubeconfig for the cluster being analysed.
  The analyzers write it to their reports volume for the length of the run
  and delete it when the run ends.
- By default the analyzers pod has no service account token
  (`console.analyzersUseServiceAccount`).
- `analyzerLimits` sets how many analyses run at once and how long one may
  run.

Use a network plugin that encrypts pod-to-pod traffic if the cluster network
is not trusted.

## Kubernetes endpoints connected with OIDC

When an OIDC token expires, Helm, install and dashboard requests refresh it
with the Kubernetes client library. The library connects from the console pod
to the issuer in the kubeconfig, then to the token endpoint that the issuer's
discovery document names. The console accepts only `https` issuer URLs that are
not loopback or link-local addresses. It does not limit where the discovery
document points or what a host name resolves to. To limit that, use a
NetworkPolicy that allows the console pod to reach only the identity providers
and clusters you use.

## Memory for Helm installs and upgrades

Charts are rendered inside the console process, and the memory that takes grows
with the chart. `HELM_MAX_CHART_BYTES` and `HELM_MAX_CONCURRENT_RENDERS` (in
`limits`) limit the download and how many run at once, not the memory one chart
uses. To limit that, set a memory limit for the namespace with a LimitRange.

## Accessing the Console

To check the status of the instance use the following command:

```
helm status my-console
```

> Note: Replace `my-console` with the value you used for the `name` parameter, or if you did not provide one, use the `helm list` command to find the release name that was automatically generated for you.

The console is exposed via an HTTPS service - `RELEASE-NAME-ui-ext` (where RELEASE-NAME is the name used for the `name` parameter when installing). You can find the details of this service with:

```
kubectl get services -n NAMESPACE
NAME                 TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)         AGE
my-console-db        ClusterIP   10.105.216.25   <none>        5432/TCP        60s
my-console-ui-ext    NodePort    10.109.207.70   <none>        443:31067/TCP   60s
```

> In this example, Stratos has been deployed withe the service configured as `NodePort`.

The URL you use for accessing Stratos will depend on the service configuration and the environment that you have used.

> Note: If you did not provide a certificate when installing, Stratos will use a self-signed certificate, so you will see a certificate warning which you access Stratos in a browser.

# Upgrading your deployment

Read the [upgrade notes](../../../docs/deploy/upgrade-notes.md) first. A release made with the 4.x chart cannot be upgraded: see [Moving from the 4.x chart](../../../docs/deploy/upgrade-notes.md#moving-from-the-4x-chart).

To update an instance to the newest version, the following assumes your instance is called `my-console`:

```
helm upgrade my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console
```

After the upgrade, perform a `helm list` to ensure your console is the latest version.

## Uninstalling

To uninstall Stratos, delete the Helm release:

```
helm uninstall my-console --namespace console
```

This also deletes the built-in database's volume claim, and with it the data.

The secret `my-console-key` stays. It holds the key that encrypts endpoint tokens, so a new install with the same name can still read the tokens in an external database. To remove it too, delete the namespace:

```
kubectl delete namespace console
```

# Advanced Topics

## Using a Load Balancer

If your Kubernetes deployment supports automatic configuration of a load balancer (e.g. Google Container Engine), specify the parameters `console.service.type=LoadBalancer` when installing.


```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console --set console.service.type=LoadBalancer
```

## Using an Ingress Controller

### Bare minimum Stratos deployment with an Ingress

1. Install an Ingress controller in your Kubernetes cluster, if it has none. `ingress-nginx` was [retired in March 2026](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/) and gets no more security fixes, so choose another one for a new cluster.
2. Create `values.yaml` with the following Stratos Helm chart configuration values:
```
console:
  service:
    ingress:
      enabled: true
      ingressClassName: my-class # from `kubectl get ingressclass`
```
3. Install Stratos:
```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console --values values.yaml
```
4. Obtain Ingress address by running `kubectl get ingress --namespace=console`, your Stratos installation should be accessible at that address.

Note that configuration above would result in a deployment with self-signed HTTPS certificates and Stratos service being a default backend for the Ingress. The following steps most likely would be required for a production deployment:

1. Acquire a static IP address for the Ingress.
2. Assign a domain name to the static IP via a DNS record and set `console.service.ingress.host` value.
3. Create a Kubernetes secret containing valid HTTPS certificates for the domain and set `console.service.ingress.secretName` value.

### Ingress configuration

If your Kubernetes Cluster supports Ingress, you can expose Stratos through Ingress by supplying the appropriate ingress configuration when installing.

This configuration is described below:

|Parameter|Description|Default|
|----|---|---|
|console.service.ingress.enabled|Enables ingress|false|
|console.service.ingress.ingressClassName|Name of the IngressClass to use. Set it to `""` for the cluster's default class. A `kubernetes.io/ingress.class` annotation replaces it.|nginx|
|console.service.ingress.annotations|Annotations to be added to the ingress resource.|{}|
|console.service.ingress.extraLabels|Additional labels to be added to the ingress resource.|{}|
|console.service.ingress.host|The host name that will be used for the Stratos service.||
|console.service.ingress.secretName|The existing TLS secret that contains the certificate for ingress.||

The chart adds annotations for `ingress-nginx`. Other controllers ignore them, so set the same things up the way your controller's documentation describes:

- HTTPS to the Stratos service. It serves port 443, with a self-signed certificate unless you provide one.
- WebSocket connections, which log streaming and application push use.
- Request bodies of up to 200 MB, for application uploads.

If `console.service.ingress.host` isn't provided, Stratos service will be used as the default backend.

By default a certificate will be generated for TLS. You can provide your own certificate by creating a secret and specifying this with `console.service.ingress.secretName`.

> Note: If you do not supply `console.service.ingress.host` but do supply `env.DOMAIN` then the host `console.[env.DOMAIN]` will be used.

## Deploying from a Private Image Repository

If the images used by the chart are hosted in a private repository, the following needs to be specified. Save the following to a file called `private_overrides.yaml`. Replace `REGISTRY USER PASSSWORD`, `REGISTRY USERNAME`, `REGISTRY URL` with the appropriate values. `USER EMAIL` can be left blank.

```
kube:
  registry:
    password: <REGISTRY USER PASSWORD>
    username: <REGISTRY USERNAME>
    hostname: <REGISTRY URL>
    email: <USER EMAIL or leave blank>
```

Deploy with:

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console -f private_overrides.yaml
```

## Deploying with your own TLS certificates

By default the console will generate self-signed certificates for demo purposes. To configure Stratos to use your provided TLS certificate, create a TLS secret in the namespace you are installing into and specify this secret name using the helm chart value `console.tlsSecretName` when installing.

Assuming you have your certificate and key in the files `tls.crt` and `tls.key`, create the secret with:

```
kubectl create secret tls -n NAMESPACE stratos-tls-secret --cert=tls.crt --key=tls.key
```

> Where `NAMESPACE` is the namespace you are installing Stratos into - you will need to manually create the namespace first if it does not already exist.

You can now install Stratos with:

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console --set console.tlsSecretName=stratos-tls-secret

```

## Passwords and Keys the Chart Makes

When you leave these values blank, the chart makes them on the first install and keeps them when you upgrade:

|Value|Purpose|
|---|---|
|console.encryptionKey|Encrypts endpoint tokens in the database. To set your own, use 64 hexadecimal characters from `openssl rand -hex 32`|
|console.sessionStoreSecret|Signs the session cookies|
|console.setupToken|Token that the setup page asks for|
|database.password|Password of the built-in database|

Tools that render the chart without reading the cluster, such as Argo CD or `helm template`, cannot keep them and make new ones each time. Set all four yourself when you use such a tool.

## Using an External Database

You can use an external PostgreSQL or MySQL database instead of the PostgreSQL that the chart installs. For MariaDB, use the type `mysql`.

Put its settings in a file called `database.yaml`:

```
database:
  external: true
  type: pgsql
  host: db.example.com
  name: console
  user: console
  password: <PASSWORD>
  tls: require
```

`port` defaults to 5432 for `pgsql` and 3306 for `mysql`. The connection is not encrypted unless you set `tls`: `require`, `verify-ca` or `verify-full` for `pgsql`, and `true`, `skip-verify` or `preferred` for `mysql`.

Deploy with:

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console -f database.yaml
```

When using an external database server, Stratos expects that you have:

- Created a user that will be used to access the database
- Created a database for the Stratos tables and data
- Granted appropriate permissions so that the user can access the database

> Note: When using a database from a Cloud provider, ensure that the username is correct - in some cases this will be `username@servername` - check the provided connection documentation

## Specifying UAA configuration

When deploying with SCF, the `scf-config-values.yaml` (see [SCF Wiki link](https://github.com/SUSE/scf/wiki/How-to-Install-SCF#configuring-the-deployment)) can be supplied when installing Stratos.

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console -f scf-config-values.yaml
```

UAA configuration can be specified by providing the following configuration.

Create a yaml file with the content below and and update according to your environment and save to a file called `uaa-config.yaml`.
```
uaa:
  endpoint: https://uaa.cf-dev.io:2793
  consoleClient:  cf
  consoleClientSecret: 
  consoleAdminIdentifier: cloud_controller.admin 
  skipSSLValidation: false
```

To install Stratos with the above specified configuration:

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console -f uaa-config.yaml
```

## Configuring a local user account

This allows for deployment without a UAA. To enable the local user account, supply a password for the local user in the deployment command, as follows. All other steps for each deployment method should be followed as in the preceding sections above.

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console --set console.localAdminPassword=<password>
```

## Specifying Annotations and Labels

In some scenarios it is useful to be able to add custom annotations and/or labels to the Kubernetes resources that the Stratos Helm chart creates.

The Stratos Helm chart exposes a number of Helm chart values that can be specified in order to do this - they are:

|Parameter|Description|Default|
|----|---|---|
|console.podAnnotations|Annotations to be added to all pod resources||
|console.podExtraLabels|Additional labels to be added to all pod resources||
|console.deploymentAnnotations|Annotations to be added to all deployment resources||
|console.deploymentExtraLabels|Additional labels to be added to all deployment resources||
|console.service.annotations|Annotations to be added to all service resources||
|console.service.extraLabels|Additional labels to be added to all service resources||
|console.service.ingress.annotations|Annotations to be added to the ingress resource||
|console.service.ingress.extraLabels|Additional labels to be added to the ingress resource||

## Requirements

### Storage Class

Stratos uses persistent volumes. In order to deploy it in your Kubernetes environment, you must
have a storage class available.

Without configuration, the Stratos Helm Chart will use the default storage class. If a default storage
class is not available, installation will fail.

To check if a `default` storage class exists, you can list your configured storage classes with `kubectl get storageclass`. If no storage class has `(default)` after it, then you need to either specify a storage class override or declare a default storage class for your Kubernetes cluster.

For non-production environments, you may want to use the `hostpath` storage class. See the [SCF instructions](https://github.com/SUSE/scf/wiki/How-to-Install-SCF#choosing-a-storage-class) for details on setting this up. Note that you will need to make this storage class the default storage class, e.g.

```
kubectl patch storageclass <your-class-name> -p '{"metadata": {"annotations":{"storageclass.kubernetes.io/is-default-class":"true"}}}'
```

Where `<your-class-name>` would be `hostpath` if you follow the SCF instructions.


### Specifying a custom Storage Class 

If no default storage class has been defined in the Kubernetes cluster. The Stratos helm chart will fail to deploy successfully. To check if a `default` storage class exists, you can list your configured storage classes with `kubectl`. If no storage class has `(default)` after it, then you need to either specify a storage class override or declare a default storage class for your Kubernetes cluster.

#### Providing Storage Class override
```
kubectl get storageclass
NAME                TYPE
ssd                 kubernetes.io/host-path   
persistent          kubernetes.io/host-path   
```

For instance to use the storage class `persistent` to deploy Console persistent volume claims, store the following to a file called `override.yaml`.

```
---
storageClass: persistent
```

If you want the built-in database to use a specific storage class (which can be different to that used for the other components), then specify the following:
```
---
storageClass: persistent
database:
  persistence:
    storageClass: persistent
```

Run Helm with the override:

```
kubectl create namespace console
helm install my-console oci://ghcr.io/cloudfoundry/stratos/charts/console --namespace=console -f override.yaml
```

#### Create a default Storage Class

Alternatively, you can configure a storage class with `storageclass.kubernetes.io/is-default-class` set to `true`. For instance the following storage class will be declared as the default. If you don't have the `hostpath` provisioner available in your local cluster, please follow the instructions on [link](https://github.com/kubernetes-incubator/external-storage/tree/master/docs/demo/hostpath-provisioner), to deploy one.

If the hostpath provisioner is available, save the file to `storageclass.yaml`

```
---
kind: StorageClass
apiVersion: storage.k8s.io/v1
metadata:
  name: default
  annotations:
    storageclass.kubernetes.io/is-default-class: "true"
provisioner: kubernetes.io/host-path # Or whatever the local hostpath provisioner is called
```

To create it in your kubernetes cluster, execute the following.

```
kubectl create -f storageclass.yaml
```

See [Storage Class documentation](https://kubernetes.io/docs/tasks/administer-cluster/change-default-storage-class/) for more information.
