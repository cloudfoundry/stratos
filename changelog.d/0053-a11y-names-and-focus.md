[Accessibility: 1.3.1 Info and Relationships]
- The side menu list no longer has empty items for the entries it hides.

[Accessibility: 1.3.5 Identify Input Purpose]
- Edit User Profile marks the given name, family name and email fields so
  that a browser can fill them in.

[Accessibility: 2.4.3 Focus Order]
- Restart, Stop, Start and Restage keep the keyboard focus while they
  run, and so do the submit buttons of the share, entitle, bind, apply
  quota, add user, rollback and variable dialogs, the service key and
  route service actions, the Kubernetes dashboard settings, the
  certificate trust check and the URI limit probe.
- Add Service Key moves the focus into the form that it opens, and back
  to the button when the form closes.

[Accessibility: 2.4.6 Headings and Labels]
- Each "Unlimited" checkbox on the quota forms names its limit, and each
  drop-down on Backup Endpoints names its endpoint.

[Accessibility: 3.3.3 Error Suggestion]
- The user-provided service, autoscaler schedule, first-run setup, deploy
  and Helm install forms say how to correct a value they refuse.

[Accessibility: 4.1.2 Name, Role, Value]
- The Theme choice in the user profile is a group of radio buttons, so a
  screen reader says which theme is chosen.

[BugFixes]
- Edit Profile checks the confirmed password again when the new password
  changes, where it could accept two that did not match.
