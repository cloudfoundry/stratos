---
title: Vulnerability Scanner Endpoints
sidebar_label: Introduction
---

vulnscan is a scanner that looks for known vulnerabilities in the droplets of
Cloud Foundry apps. With a scanner registered, Stratos shows what it found:
over all apps, by org, and for each app. [Vulnerabilities](vulnerabilities.md)
describes these pages and who sees what.

This page is for Stratos administrators. The scanner itself is deployed and
configured apart from Stratos, with its own deployment guide.

## Before you register a scanner

- **The Cloud Foundry is an endpoint too.** Stratos asks a scanner about the
  Cloud Foundry endpoints that are registered here, and finds by their API
  addresses which of them it serves. One scanner can serve several, and
  several scanners can be registered.
- **The scanner is reached over HTTPS.** Every call to it carries the token of
  a signed-in user, so its certificate is always checked.
- **The scanner accepts the client of Stratos.** See the next section.
- **The scanner is recent enough.** The pages need v0.1.0-alpha.5 or later. With an
  older one, some of them say that the scanner has to be updated.

### Allow the UAA client of Stratos

Stratos has no account of its own on the scanner. It passes on the token of
the user's connection to the Cloud Foundry, and that token names the UAA client
it was issued to. The scanner accepts only the clients in its
`allowed_client_ids` setting, for each Cloud Foundry it serves. Put these on
that list:

| Client | When |
| --- | --- |
| The **Client ID** of the Cloud Foundry endpoint | It was entered when the endpoint was registered |
| `CF_CLIENT` (`cf` when unset) | The endpoint was registered without a Client ID, or by Stratos itself |
| `CONSOLE_CLIENT` | Stratos uses [SSO login](../../advanced/sso.md), and connects users to the Cloud Foundry as they sign in |

The scanner reads this list when it starts, so restart it after a change.

When a client is missing, the pages say for that Cloud Foundry: "refused: the
scanner did not accept your session".

`cf` is also the client of the cf CLI. In production, give Stratos a client of
its own: create it in the UAA, set it as `CF_CLIENT` and `CF_CLIENT_SECRET` in
the configuration of Stratos, and add it to the scanner's list. It needs the
grants that [connecting users](../cf/cf.md#registering-a-cloud-foundry-endpoint)
needs. Endpoints that are already registered keep the client they have; change
it in **Edit Endpoint**. Users who were connected with the old client connect
again.

## Registering a scanner

1. On the Endpoints page click **+** (Register Endpoint) and pick
   **Vulnerability scanner**.
2. Enter a name and the scanner's address.
3. If its certificate is signed by a certificate authority that Stratos does
   not already trust, tick **Use a CA Certificate for the endpoint** and paste
   the CA's PEM.
4. Click **Register**.

Stratos asks the scanner for its health check and registers it only when that
answers. Only administrators can register a scanner. An address without
`https`, and **Skip SSL validation for the endpoint**, are refused.

There is nothing to connect: every user of Stratos has the scanner at once,
through their own connection to the Cloud Foundry. **Vulnerabilities** appears
in the side navigation, and the apps of a Cloud Foundry that the scanner serves
get a **Vulnerabilities** tab.

A Cloud Foundry that is added to a scanner later shows up within a few minutes.

## Presenting a client certificate

A scanner can ask Stratos for a client certificate besides the user's token, so
that a stolen token is of no use elsewhere. Stratos presents one when the
scanner asks for it:

| Stratos runs | Certificate |
| --- | --- |
| As a Cloud Foundry app | The app's instance identity, which Cloud Foundry provides and renews. Nothing has to be set. |
| Anywhere else | The pair of PEM files named by `VULNSCAN_CLIENT_CERT_FILE` and `VULNSCAN_CLIENT_KEY_FILE` |

Set both variables, or neither. Stratos reads the files again when they change,
so a renewed certificate needs no restart.

On the scanner, its operator enters which certificates it accepts from which
client: the GUID of the Stratos app, or a name in the certificate. To require a
certificate, Stratos needs the UAA client of its own described above: the
scanner refuses to require one for `cf`, as that would lock out users of the cf
CLI.

The scanner takes calls with a certificate on a separate port. Register that
address. When Stratos and the scanner run on the same Cloud Foundry, it can be
an internal route, and Stratos needs a network policy to it:

```bash
cf target -o <stratos-org> -s <stratos-space>
cf add-network-policy <stratos-app> <scanner-app> --protocol tcp --port <port> -o <scanner-org> -s <scanner-space>
```

## Checking that it works

Open **Vulnerabilities** and then **Scanner status**, which administrators and
global auditors have. It shows for each Cloud Foundry how many of its apps are
scanned, and how old the vulnerability databases are.

| What you see | What to check |
| --- | --- |
| "No connected Cloud Foundry endpoint has a scanner" | That you are connected to the Cloud Foundry, and that the scanner's configuration has its API address |
| "refused: the scanner did not accept your session" | The client, in `allowed_client_ids`. When the scanner requires a certificate: the port, and the certificate it accepts |
| "unreachable" | The scanner, its certificate and the network. The log of Stratos has the reason |
| "Last complete check for apps: none yet" | Nothing at first: a new scanner needs time to find and scan all apps |

## Stratos without a scanner

Without a registered scanner the pages, the tab and the card do not show. Only
the entry **Vulnerability scanner** in the Register Endpoint dialog is there.

To build Stratos without that entry too, leave out both parts of the extension:

- the frontend package `@stratosui/vulnscan`
- the backend plugin `vulnscan`

[Remove Stratos Packages](../../extensions/disable-packages.md) describes how.
Unregister the scanners first: a scanner that is still registered stays in the
list of endpoints.
