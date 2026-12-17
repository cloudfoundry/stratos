[Chores]
- Dependency updates:

| Package                                        | From         | To           |
|------------------------------------------------|--------------|--------------|
| Go                                             | 1.27.4       | 1.27.5       |
| Node.js                                        | 26.13.1      | 26.15.0      |
| golangci-lint                                  | 2.14.0       | 2.16.0       |
| Angular CLI, build, devkit                     | 22.3.1       | 22.3.2       |
| @angular/aria, cdk                             | 22.3.2       | 22.3.4       |
| @analogjs/vite-plugin-angular, vitest-angular  | 3.1.0        | 3.2.0        |
| @oxc-project/runtime                           | 0.159.0      | 0.163.0      |
| @playwright/test                               | 1.65.2       | 1.66.0       |
| acorn                                          | 8.19.0       | 8.19.2       |
| baseline-browser-mapping                       | 2.11.43      | 2.11.44      |
| eslint                                         | 10.16.0      | 10.17.0      |
| jsdom                                          | 31.1.0       | 31.3.0       |
| marked                                         | 18.4.1       | 18.4.2       |
| typescript-eslint                              | 8.75.0       | 8.76.0       |
| vite                                           | 8.2.4        | 8.3.8        |
| write-excel-file                               | 4.1.10       | 4.1.17       |
| code.cloudfoundry.org/clock                    | 1.99.0       | 1.100.0      |
| github.com/andybalholm/brotli                  | 1.2.0        | 1.2.7        |
| github.com/aws/aws-sdk-go-v2                   | 1.49.1       | 1.51.0       |
| github.com/aws/aws-sdk-go-v2/config            | 1.33.29      | 1.34.1       |
| github.com/aws/aws-sdk-go-v2/credentials       | 1.21.10      | 1.22.1       |
| github.com/aws/aws-sdk-go-v2/service/sts       | 1.56.0       | 1.57.1       |
| github.com/labstack/echo/v5                    | 5.4.7        | 5.5.0        |
| golang.org/x/crypto                            | 0.61.0       | 0.62.0       |
| golang.org/x/net                               | 0.64.0       | 0.65.0       |
| caniuse-lite (docs site)                       | 1.0.30001832 | 1.0.30001834 |
| lucide-react (docs site)                       | 1.89.0       | 1.93.0       |
| postcss (docs site)                            | 8.5.34       | 8.5.35       |
| prettier (docs site)                           | 3.10.2       | 3.10.3       |

[Security Updates]
- Go moved from 1.27.4 to 1.27.5. These standard library fixes are on
  code the backend uses:

| Advisory         | What it fixes                                                        |
|------------------|----------------------------------------------------------------------|
| [CVE-2026-97044] | Excessive CPU use in internationalized domain name processing        |
| [CVE-2026-97047] | Excessive CPU use when a proxy forwards many trailers                |
| [CVE-2026-97048] | Excessive allocations when parsing media types                       |
| [CVE-2026-97049] | Large headers kept in memory by small multipart field names          |
| [CVE-2026-97050] | Excessive memory use from unused JSON decoding errors                |
| [CVE-2026-97053] | An HTTPS proxy connection pooled under the target's name             |

- The development server, run from a source checkout, moved to Vite
  8.3.8, which fixes a critical advisory for servers open to the network
  ([GHSA-p4f5-76q4-ffq7]). A released console does not contain Vite.
- Indirect `semver` copies moved to versions with a fix
  ([GHSA-rfgr-cjwv-66j6]).

[CVE-2026-97044]: https://pkg.go.dev/vuln/GO-2026-7051
[CVE-2026-97047]: https://pkg.go.dev/vuln/GO-2026-7052
[CVE-2026-97048]: https://pkg.go.dev/vuln/GO-2026-7037
[CVE-2026-97049]: https://pkg.go.dev/vuln/GO-2026-7039
[CVE-2026-97050]: https://pkg.go.dev/vuln/GO-2026-7038
[CVE-2026-97053]: https://pkg.go.dev/vuln/GO-2026-7049
[GHSA-p4f5-76q4-ffq7]: https://github.com/advisories/GHSA-p4f5-76q4-ffq7
[GHSA-rfgr-cjwv-66j6]: https://github.com/advisories/GHSA-rfgr-cjwv-66j6
