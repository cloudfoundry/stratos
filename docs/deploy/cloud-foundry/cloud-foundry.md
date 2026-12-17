---
id: cloud-foundry
title: Deploying as a Cloud Foundry Application
sidebar_label: Deploy as an Application
---

In this case, Stratos is deployed in a manner optimized for the management of a single Cloud Foundry instance. The 'Endpoints Dashboard' that allows multiple Cloud Foundry endpoints to be registered is not deployed. An extra component is deployed that detects that the Console is running as Cloud Foundry which does the following:

- Automatically detects the Cloud Foundry endpoint and located the UAA Endpoint to use for authentication
- Authenticates directly against the UAA for the Clound Foundry where the Console is deployed and assumes that Cloud Foundry admins are also Console admins (the UAA Scope 'cloud_controller.admin' is used to identify admins)
- Uses a SQLite database rather than Postgres
- Automatically connects to the Cloud Foundry endpoint when a user logs in to simplify the user flow when using the Console in this case

In this case, the front-end web application static resources are served by the API Server back-end rather than a separate web server.

By default, a non-persistent SQLite database is used - by automatically registering the cloud foundry endpoint and connecting to it on login, all data stored in the database can be treated as ephemeral, since it will be re-created next time a user logs in. Cloud Foundry Session Affinity is used to ensure that when scaling up the Console Application to multiple instances, the user is also directed to the instance which will know about them and their endpoints (since each Application instance will have its own local SQLite store).

Alternatively, Stratos can be configured [with a persistent Cloud Foundry database service](db-migration.md), which enables features requiring persistence such as user favorites. Deployments that deliberately stay on SQLite can still make its data recoverable across pushes — see [Persisting the SQLite database](sqlite-persistence.md).

## Deployment Steps

Stratos can be pushed as an application to Cloud Foundry. 

You can do it in three ways:

1. [Deploy Stratos from a release](#deploy-stratos-from-a-release) (pre-built, fastest push)
1. [Deploy Stratos from source](#deploy-stratos-from-source)
1. [Deploy Stratos from docker image](#deploy-stratos-from-docker-image)

You will then be able to open a web browser and navigate to the console URL:

`https://console.<DOMAIN>`

Where `<DOMAIN>` is the default domain configured for your Cloud Foundry cluster.

To login use the following credentials detailed [here](../access.md).

If you run into issues, please refer to the [Troubleshooting Guide](cf-troubleshooting.md) below.

> The console will pre-configure the host Cloud Foundry endpoint. No other CF instance should be registered unless the instructions in
 the section [Associate Cloud Foundry database service](#associate-cloud-foundry-database-service) are followed.
 All other deployment methods (helm, docker all-in-one, etc) allow the registration of multiple CF instances by default.

> [!NOTE]
> 1. You need the cf CLI command line tool installed and available on the path.
> 1. You need to have configured the cf cli to point to your Cloud Foundry cluster, to be authenticated with your credentials and to be targeted at the organization and space where you want the console application be created.
> 1. You may need to configure Application Security Groups on your Cloud Foundry Cluster in order that  Stratos can communicate with the Cloud Foundry API. See [the troubleshooting guide](cf-troubleshooting.md#application-security-groups) for more information.
> 1. The Stratos Console will automatically detect the API endpoint for your Cloud Foundry. To do so, it relies on the `cf_api_url` value inside the `VCAP_APPLICATION` environment variable. If this is not provided by your Cloud Foundry platform, then you must manually update the application manifest as described in the [troubleshooting guide](cf-troubleshooting.md#console-fails-to-start).

### Running Stratos in Production Environments

Please be aware of the following when running Stratos in a production environment:

#### Configure a Session Store Secret

Stratos uses a Session Store Secret to protect the user session cookie. We recommend that you set your own value for this secret - choosing an alphanumeric string of your choice.

You can configure this secret by editing the application manifest and adding to the `env` section, e.g.

```
applications:
- name: console
  ... memory, disk settings here
  env:
    SESSION_STORE_SECRET: <your session store secret here>
```

#### Pre-configure UAA client used for user invites

> You can skip this step and configure any CFs invite clients via the Stratos UI.

 To set the UAA client for user invites, supply the client id and client secret as environment variables as shown below:

  ```
  INVITE_USER_CLIENT_ID=<UAA_CLIENT_ID>
  INVITE_USER_CLIENT_SECRET=<UAA_CLIENT_SECRET>
  ```

This will set the UAA client and UAA secret used to invite users for the default CF only.

See the [invite users guide](../../endpoints/cf/invite-user-guide.md) for more information about user invites in Stratos.

#### Use of the Default Embedded SQLite Database

We do not recommend deploying Stratos to a production environment using the default embedded SQLite Database. Instead we recommend creating
and binding a database service instance to Stratos - for more information see [here](db-migration.md).

### Deploy Stratos from a release

Each Stratos [GitHub release](https://github.com/cloudfoundry/stratos/releases) includes a pre-built, `cf push`-ready package: `stratos-cf-<version>.zip` (Linux/amd64). The backend binary and the compiled UI are already in the zip, so the push uses the `binary_buildpack` and does no build during staging - this is the fastest way to get the console running and needs far less memory than a source push.

1. Download `stratos-cf-<version>.zip` from the release you want and unpack it:

    ```
    unzip stratos-cf-<version>.zip -d stratos-console
    cd stratos-console
    ```

    The folder contains the `jetstream` binary, the `ui/` assets, `manifest.yml`, `Procfile` and `config.properties`.

2. **Edit `manifest.yml` before pushing.** The bundled config ships with development defaults that are not safe to run as-is. At a minimum, set your own values in the `env:` block (values there override `config.properties`):

    ```yaml
    applications:
      - name: console
        memory: 512M
        disk_quota: 1024M
        buildpack: binary_buildpack
        command: ./jetstream
        env:
          # REQUIRED with a database service. Set it once and keep it.
          # Generate one with: openssl rand -hex 32
          ENCRYPTION_KEY: <your 32-byte hex key>
          # REQUIRED - the shipped default is a placeholder.
          SESSION_STORE_SECRET: <your session store secret>
    ```

    Set a route/domain for your foundation if `console.<DOMAIN>` is not what you want, and see [Running Stratos in Production Environments](#running-stratos-in-production-environments) above for session store, SQLite and user-invite guidance. Certificates of Cloud Foundry and the UAA are verified by default. If your platform does not use trusted certificates, opt out with `cf set-env console SKIP_SSL_VALIDATION true` (or add `SKIP_SSL_VALIDATION: true` to the manifest `env`) and restage; in production with valid certificates leave it unset.

    To brand the console, edit `ui/assets/company-config.json` and the title in `ui/index.html` now, before pushing; see [How to Rebrand](../../branding-architecture.md#how-to-rebrand).

3. Push from the unpacked folder:

    ```
    cf push
    ```

    `cf push` with no arguments uses the bundled `manifest.yml` and the current folder as the application bits. As with the other methods, the console auto-detects the host Cloud Foundry API from `VCAP_APPLICATION`; if your platform does not provide `cf_api_url`, set it manually as described in the [troubleshooting note](cf-troubleshooting.md#console-fails-to-start).

> [!NOTE]
> The package is Linux/amd64. There is no build step in this path, so the historic source-push memory figures do not apply - the bundled manifest's `512M` is what production deployments run.

### Deploy Stratos from source

Build the same `cf push`-ready package a release contains, then push it. You need the tools in
[Required Runtimes](../../developer-environment.md#required-runtimes) installed locally.

```
git clone https://github.com/cloudfoundry/stratos
cd stratos
git checkout <release tag>     # for example v5.5.5; omit to build the current develop branch
make install
make build release cf
cf push
```

`make build release cf` builds the UI, cross-compiles the backend for Linux/amd64 and stages both in `dist/cf-package`. The repository's
`manifest.yml` pushes that directory with the `binary_buildpack`, so nothing is built during staging. See
[CF Release Build Process](../../developer-environment.md#cf-release-build-process) for the individual steps.


#### Memory Usage

`512M` is the figure to use, and it is what the bundled manifest ships with.

Older guidance said `1512MB`. That number was never a runtime requirement - it
was staging headroom for the custom buildpack compiling the Angular application
during `cf push`, raised step by step through 2018 as the build grew, and the
advice was always to scale it back down afterwards. Nothing is built during
staging on the current path, so it no longer applies.

### Deploy Stratos from docker image

Deploy Stratos using the [`ghcr.io/cloudfoundry/stratos`](https://github.com/cloudfoundry/stratos/pkgs/container/stratos) docker image

> [!IMPORTANT]
> Your Cloud Foundry must have docker support [enabled](https://docs.cloudfoundry.org/adminguide/docker.html#enable).

```
cf push console -o ghcr.io/cloudfoundry/stratos:latest -m 128M -k 512M
```
> Note: You can replace `console` in the command above with a name of your choice for the application

Alternatively cf push using a manifest

- download [manifest-docker.yml](https://raw.githubusercontent.com/cloudfoundry/stratos/master/manifest-docker.yml) or create your own manifest file:
    ```yaml
    applications:
    - name: console
      docker:
        image: ghcr.io/cloudfoundry/stratos:latest
      instances: 1
      memory: 128M
      disk_quota: 512M
    ```
- now, you can simply push it to Cloud Foundry:
    ```
    cf push -f manifest-docker.yml
    ```
- Certificates of Cloud Foundry and the UAA are verified. If your platform does not use trusted certificates, set `SKIP_SSL_VALIDATION=true` with `cf set-env console SKIP_SSL_VALIDATION true` and restage.

## Upgrade Stratos

Read the [upgrade notes](../upgrade-notes.md) before you push a new version.

## Associate Cloud Foundry database service
Follow instructions [here](db-migration.md).

## Use SSO Login

By default Stratos will present its own login UI and only supports username and password authentication with your UAA. You can configure Stratos to use UAA's login UI by specifying the `SSO_LOGIN` environment variable in the manifest, for example:

```
applications:
- name: console
  ... memory, disk settings here
  env:
    SSO_LOGIN: true
```

When SSO Login is enabled, Stratos will also auto-connect to the Cloud Foundry it is deployed in using the token obtained during the SSO Login flow.

For more information - see [Single-Sign On](../../advanced/sso.md).
