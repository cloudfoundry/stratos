[Breaking Changes]
- Admin scopes are matched by whole name. A user whose scope list only contains the admin scope inside a longer name (for example `stratos.admin.readonly` when the admin scope is `stratos.admin`) is no longer an administrator. A read-only Cloud Foundry administrator (`cloud_controller.admin_read_only`) still counts as an administrator, as before. `CONSOLE_ADMIN_SCOPE` may now list several scopes separated by commas.
- A user who may register endpoints but is not a Stratos administrator can no longer register an endpoint whose address is, or resolves to, a loopback, link-local, unspecified or multicast address. Administrators are not affected.
- Changing a password in Stratos now ends the user's other sessions; the session that made the change stays signed in. A password changed directly in the UAA does not. Upgrading adds a `session_not_before` table to the database.
- The console's UAA client secret saved by the setup page is now stored encrypted with `ENCRYPTION_KEY`. A secret saved earlier is read as before and encrypted the first time it is loaded. As with endpoint secrets, changing `ENCRYPTION_KEY` makes the stored secret unreadable. An older version cannot read the encrypted secret either: before going back to one, restore the database from before the upgrade, or delete the `CONSOLE_CLIENT_SECRET` row from the `config` table and set that environment variable.

[Features]
- `LOCAL_SESSION_MAX_AGE` (seconds, default 0 for no limit) sets the longest a local-user session lasts from sign-in.
- `PASSWORD_HASH_CONCURRENCY` (default 4) limits how many password hashes or checks run at the same time; more wait for a free slot.

[BugFixes]
- First-run setup with a local admin creates the account before it records setup as done, so a failed attempt can be retried.
- The SSO callback answers 404 when SSO login is off.
- JSON request bodies on the `/api/v1` routes are limited like those on the session routes.
- Login and endpoint registration requests no longer write passwords or client secrets to the log.
- The `cf api` command on the Getting Started page quotes an endpoint address that holds characters a shell treats specially.
- The edit organization form sends the suspended status only after the organization has loaded.
