[Features: Vulnerability Scanning]
- Stratos can now talk to a [vulnscan] scanner, which reports known
  vulnerabilities in the packages of Cloud Foundry apps' droplets. An
  administrator registers the scanner as an endpoint (HTTPS with
  verified TLS only). Stratos finds which registered Cloud Foundry each
  scanner serves and makes scanner calls for a signed-in user with that
  user's own Cloud Foundry token, so the scanner decides what each user
  may see. No pages use it yet.
- A scanner that asks for a client certificate gets the app's instance
  identity when Stratos runs on Cloud Foundry, otherwise the pair named
  by `VULNSCAN_CLIENT_CERT_FILE` and `VULNSCAN_CLIENT_KEY_FILE`. The
  files are read again when they change.

[vulnscan]: https://github.com/cloudfoundry-community/vulnscan
