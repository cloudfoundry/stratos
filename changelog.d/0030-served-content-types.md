[Breaking Changes]
- A response from an endpoint through the single-request proxy is now sent with the endpoint's own `Content-Type` only when it is a type a browser does not show as a page (JSON, plain text, PDF, PostScript, images, audio, video, fonts, archives). Any other type, such as HTML or XML, is sent as `application/octet-stream`. Set `PROXY_EXTRA_RESPONSE_CONTENT_TYPES` (comma separated media types, for example `application/xml`) to pass more types on as sent.
- A clone for a Git source now follows redirects of the repository URL itself and checks each host it leads to; a redirect to another host is refused when an access token or credentials in the URL are in use. `CF_PUSH_GIT_MAX_REDIRECTS` (default 5) sets how many redirects are followed.

[BugFixes]
- Chart READMEs, values files and Artifact Hub logos are now sent with a fixed type and a sandbox policy instead of a type guessed from their content.
- The web server of the UI image no longer uses the query string to pick a file: a real file is served with or without a query string, and a folder without an index file, such as `/kubernetes`, gives the app page.
- Uploaded archives are extracted through a root folder: an entry below a symlink, or a symlink that leads outside the folder, now refuses the archive.
- Git clones for a deployment connect to the address that was checked for the repository host.
- The chart URLs the console sends to the browser no longer carry the user and password of a repository registered with them in its address; installs and upgrades from that repository still work.
- Unused chart cache folders of endpoints that are no longer registered are removed when the console starts.
