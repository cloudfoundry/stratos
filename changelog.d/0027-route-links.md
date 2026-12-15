[BugFixes]
- **App routes:** An app with more than 50 routes or service bindings now
  shows all of them. Deleting the app offers every route, so none are left
  behind. A service instance's page also shows all of its bound apps. (#6316)
- **Route links:** Routes on an internal domain no longer get a link, because
  a browser cannot open them. The app's Visit button opens the first route that
  a browser can open, and is disabled when there is none.
- **Route lists:** TCP routes on the Cloud Foundry and space Routes pages no
  longer show their port twice.
