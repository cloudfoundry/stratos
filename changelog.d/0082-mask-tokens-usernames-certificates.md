[Features]
- On an application's Variables tab and the pages of a service instance,
  more is hidden until you ask for it, so that someone who can see your
  screen learns less (#6427):
  - Usernames, hosts and ports, also in URLs and connection strings, and
    every field of a service's credentials.
  - Tokens of GitHub, GitLab and Slack, JWTs and AWS access key IDs, under
    any variable name.
  - Certificates, public keys and fingerprints.
  - Everything below a secret name, and the same secret under another name.
- Secrets in the parameters of a service instance are hidden, with a button
  to show them.

[BugFixes]
- The Show and Hide buttons of service credentials say which field they are
  for, so a screen reader can tell them apart.
- The Visit button of an application that cannot be visited is announced as
  a link that is not available.
