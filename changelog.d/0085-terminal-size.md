[BugFixes]
- The terminal of an application and of Kubernetes tells the shell its size on
  each connection. Before, the shell of an application worked with 84 rows by 80
  columns until the browser window was resized.
