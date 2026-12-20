---
id: access
title: Accessing Stratos
sidebar_label: Accessing Stratos 
---

Depending on the deployment mode, you may require access to an UAA. Stratos also has the option to configure a local user account which removes the need for a UAA in non-Cloud Foundry deployments.

## Cloud Foundry deployment

In a Cloud Foundry deployment, the Console will be configured to use the UAA used by the Cloud Foundry instance.
Therefore, the login credentials will be the CF credentials for the user. A Cloud Foundry administrator (a user with the `cloud_controller.admin` scope) will also be a Console administrator.

## Kubernetes deployment

In a Kubernetes deployment using Helm, no UAA instance is deployed. Users have the choice to either provide their own UAA to authenticate against, or alternatively Stratos may be configured at deployment, to use a local user account.

## Docker, single container deployment

The single container deployment does not contain a UAA. The instructions specified for a Kubernetes deployment apply to this, including the local user account option.

## Console Login

### Log in to Stratos With UAA

The Console will start in a setup mode and users will need to provide the following to complete the setup:
1. The [setup token](#the-setup-token)
2. UAA Endpoint
3. If SSL Validation should be enforced
4. Username and password for a user who has required Console administrator scope
5. The UAA Client ID and client secret

Once the user provides this information, the user will be able to select the scope which should be used to identify a Console admin.

### The setup token

The setup page asks for a token, so that only someone who runs the console can
set it up. A console that is already set up never asks for it, and neither does
one that gets its sign-in settings from Cloud Foundry or the environment.

| Deployment | Where to find the token |
|------------|-------------------------|
| Docker, single container | In the container's log. Look for `First-run setup needs a setup token` and copy the `setup_token` value. A restart makes a new token. |
| Kubernetes (Helm) | In the release secret: `kubectl get secret <release>-secret -n <namespace> -o jsonpath='{.data.setupToken}' \| base64 -d` |

To choose the token yourself, set `SETUP_TOKEN`, or `console.setupToken` in the
Helm chart. A script that calls the setup requests directly sends the token in
the `X-Stratos-Setup-Token` header.

`SETUP_TOKEN_REQUIRED=false` turns the token off. Until setup is finished,
anyone who can reach the console can then set it up.

Setup does not connect to a UAA on a loopback or link-local address, such as
`https://localhost:8443`. Set `SETUP_ALLOW_LOCAL_UAA=true` to allow it.

### Log in to Stratos with local user account

**Helm deployment**

With local user account configured, the console will present the login screen on startup. Log in with username: ```admin```, and the password you configured in the Stratos deployment command. The local user account has admin permissions.

**Docker, single container deployment**

Log in to the console using the local user credentials you configured when building/deploying the container.

### Quickly setting up a UAA for development

1. We will setup two containers that are linked to each other
```
$ docker network create --driver=bridge dev-bridge
```

1. Bring up the single container Console
```
$ docker run -p 5443:5443 --net=dev-bridge --name console ghcr.io/cloudfoundry/stratos:latest
```

2. Bring up the UAA
```
$ docker run --net=dev-bridge --name=uaa --rm splatform/stratos-uaa
```

3. Access the Console at `http://localhost:5443/` and provide the following information:
UAA Endpoint API URL:  `http://uaa:8080`
Client ID: `console`
Client Secret: Leave this blank
Admin Account: `admin`
Password: `hscadmin`

4. Click enter and select the following from the list:
`stratos.admin`

5. The Console is now ready to be used

## Signing out

Stratos offers Sign Out in two places: at the foot of the side navigation, and
in the user menu in the page header.

The side navigation button can be hidden on its own by setting
`HIDE_NAV_LOGOUT` to `true`. This is presentation only — the user menu keeps
its Sign Out, so the ability to log out is unchanged. Use it where the extra
button is redundant or crowds the navigation.

| Deployment | How to set it |
|------------|---------------|
| Cloud Foundry | `cf set-env console HIDE_NAV_LOGOUT true`, then restage |
| Kubernetes (Helm) | `--set console.ui.hideNavLogout=true` |
| Docker, single container | `docker run -e HIDE_NAV_LOGOUT=true ...` |

Both buttons disappear when there is no session to end. Running with
`AUTH_ENDPOINT_TYPE=none` grants the `stratos.noauth` scope, and Stratos hides
Sign Out everywhere regardless of `HIDE_NAV_LOGOUT`.
