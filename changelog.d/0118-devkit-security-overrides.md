[Security Updates]
- `http-proxy-middleware` moved from 4.2.1 to 4.2.2 and `terser` from
  5.51.2 (and 5.43.1) to 5.51.4 in the frontend build and the devkit,
  through overrides: the Angular devkit 22.3.0 pins the affected
  versions exactly. Both are build and development tools; neither runs
  in the released console:

| Advisory              | What it fixes                                                                         |
|-----------------------|---------------------------------------------------------------------------------------|
| [GHSA-hvp5-3mrg-q5hg] | Gateway crash from an `Upgrade` request outside `pathFilter` followed by a TCP reset  |
| [GHSA-6jpm-p5cq-9q44] | Input source map `sourcesContent` leaks the input source code                         |

[GHSA-hvp5-3mrg-q5hg]: https://github.com/advisories/GHSA-hvp5-3mrg-q5hg
[GHSA-6jpm-p5cq-9q44]: https://github.com/advisories/GHSA-6jpm-p5cq-9q44
