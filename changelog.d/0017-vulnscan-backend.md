[Features]
- Stratos can register a vulnscan scanner as an endpoint (administrators
  only, HTTPS with TLS checks required). The backend finds which
  registered Cloud Foundry each scanner serves and forwards scanner API
  calls for a signed-in user with that user's own Cloud Foundry token,
  so the scanner decides what each user may see. No pages use it yet.
