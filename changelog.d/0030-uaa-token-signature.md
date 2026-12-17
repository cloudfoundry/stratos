[Breaking Changes]
- Stratos now checks the signature and lifetime of every token it receives from a UAA at sign-in, single sign-on and token refresh, using the keys that UAA publishes at `/token_keys`. The key list is read with the same TLS settings as the token request. A UAA whose tokens are signed with a symmetric key is supported only when it gives that key to the Stratos client (the request is repeated with the client's credentials, which a UAA normally allows only for a client holding `uaa.resource`); otherwise sign-in is refused. There is no setting to turn the check off.

[Features]
- Signing keys are cached and read again once when a token names a key the cache does not hold, so UAA key rotation needs no restart. If the UAA is briefly unreachable, the keys already read keep being used. They are held in memory, so the first sign-in after Stratos restarts needs the UAA to be reachable.
- New settings: `UAA_TOKEN_KEYS_CACHE_TTL_IN_SECS` (default 3600), `UAA_TOKEN_KEYS_REFRESH_INTERVAL_IN_SECS` (default 30), `UAA_TOKEN_CLOCK_SKEW_IN_SECS` (default 60).
