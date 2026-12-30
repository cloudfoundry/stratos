[Chores]
- Backend dependency updates:

| Package                                          | From   | To     |
|--------------------------------------------------|--------|--------|
| github.com/grpc-ecosystem/grpc-gateway/v2        | 2.29.0 | 2.34.0 |
| github.com/prometheus/common                     | 0.72.0 | 0.74.0 |
| github.com/prometheus/procfs                     | 0.22.0 | 0.23.0 |
| go.opentelemetry.io/contrib/exporters/autoexport | 0.67.0 | 0.73.0 |
| go.opentelemetry.io/proto/otlp                   | 1.11.0 | 1.11.1 |
| go.yaml.in/yaml/v2                               | 2.4.4  | 2.4.5  |
| google.golang.org/grpc                           | 1.84.0 | 1.85.0 |

- The OpenTelemetry exporters move to 1.48.0, and the log exporters to 0.24.0.
  Only tests of the Helm library use them; they are not part of the Stratos
  backend.
