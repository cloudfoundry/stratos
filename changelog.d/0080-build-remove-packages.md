[BugFixes]
- Leaving a frontend package out of a build works again. The packages named in
  `STRATOS_BUILD_REMOVE`, or under `packages.exclude` in `stratos.yaml`, stayed
  in the build whatever was set
- The ACME example of the extension documentation builds again
