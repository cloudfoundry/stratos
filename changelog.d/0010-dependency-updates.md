[Chores]
- Dependency updates:

| Package                                        | From         | To           |
|------------------------------------------------|--------------|--------------|
| Angular framework                              | 22.3.2       | 22.3.3       |
| Angular CLI, build, devkit                     | 22.3.0       | 22.3.1       |
| @analogjs/vite-plugin-angular, vitest-angular  | 3.0.1        | 3.1.0        |
| @playwright/test                               | 1.65.1       | 1.65.2       |
| @types/node                                    | 26.6.6       | 26.6.12      |
| baseline-browser-mapping                       | 2.11.39      | 2.11.43      |
| chart.js                                       | 4.6.1        | 4.6.3        |
| css-what                                       | 8.0.0        | 8.1.0        |
| eslint                                         | 10.15.0      | 10.16.0      |
| glob                                           | 14.0.6       | 15.0.3       |
| js-yaml                                        | 5.5.0        | 5.6.0        |
| jsdom                                          | 31.0.1       | 31.1.0       |
| marked                                         | 18.3.0       | 18.4.1       |
| sass                                           | 1.108.2      | 1.109.0      |
| typescript-eslint                              | 8.74.0       | 8.75.0       |
| write-excel-file                               | 4.1.1        | 4.1.10       |
| code.cloudfoundry.org/clock                    | 1.98.0       | 1.99.0       |
| github.com/aws/aws-sdk-go-v2                   | 1.48.2       | 1.49.1       |
| github.com/aws/aws-sdk-go-v2/config            | 1.33.23      | 1.33.29      |
| github.com/aws/aws-sdk-go-v2/credentials       | 1.21.5       | 1.21.10      |
| github.com/aws/aws-sdk-go-v2/service/sts       | 1.53.2       | 1.56.0       |
| github.com/coder/websocket                     | 1.8.15       | 1.8.16       |
| github.com/fivetwenty-io/capi/v3               | 3.236.2      | 3.238.1      |
| github.com/ncruces/go-sqlite3                  | 0.38.1       | 0.39.0       |
| golang.org/x/crypto                            | 0.59.0       | 0.61.0       |
| helm.sh/helm/v3                                | 3.22.1       | 3.22.2       |
| k8s.io/api, apimachinery, client-go            | 0.37.3       | 0.37.4       |
| sigs.k8s.io/aws-iam-authenticator              | 0.7.24       | 0.7.25       |
| @radix-ui/react-avatar (docs site)             | 1.3.1        | 1.3.4        |
| @radix-ui/react-slot (docs site)               | 1.5.0        | 1.5.3        |
| caniuse-lite (docs site)                       | 1.0.30001829 | 1.0.30001832 |
| lucide-react (docs site)                       | 1.87.0       | 1.89.0       |
| prettier (docs site)                           | 3.10.1       | 3.10.2       |
| tailwind-merge (docs site)                     | 3.7.1        | 3.7.3        |

[BugFixes]
- Foundation Shape: a spreadsheet download of a large foundation no
  longer fails without a message. A sheet over about 160 kB needed a web
  worker that the console's Content Security Policy refuses; both
  spreadsheet downloads now work without one.

[Security Updates]
- `helm.sh/helm/v3` moved from 3.22.1 to 3.22.2 in the Kubernetes
  plugin. It fixes six advisories in Helm 3; these three cover loading
  and installing a chart, which Stratos does:

| Advisory              | What it fixes                                                             |
|-----------------------|---------------------------------------------------------------------------|
| [GHSA-57p9-mwjh-ccg7] | Memory exhaustion from a chart archive with too many entries              |
| [GHSA-93vf-7wpc-3qjq] | Memory exhaustion and limited blind SSRF through a chart schema's `$ref`  |
| [GHSA-h9jf-x595-f46h] | Memory exhaustion from deeply nested or wide subchart archives            |

- Indirect packages of the build, the tests, the docs site and
  `tools/stb` moved to versions with fixes. This clears every known
  advisory from the docs site and `tools/stb`, and all but six from the
  main lockfile, none critical.

[GHSA-57p9-mwjh-ccg7]: https://github.com/helm/helm/security/advisories/GHSA-57p9-mwjh-ccg7
[GHSA-93vf-7wpc-3qjq]: https://github.com/helm/helm/security/advisories/GHSA-93vf-7wpc-3qjq
[GHSA-h9jf-x595-f46h]: https://github.com/helm/helm/security/advisories/GHSA-h9jf-x595-f46h
