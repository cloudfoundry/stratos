[Maintainability]
- The Helm release list orders overlapping loads with the shared
  `LatestCall` helper the other data services use, in place of its own
  counter.
