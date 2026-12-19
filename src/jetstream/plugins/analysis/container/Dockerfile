# The analyzers: a small API server that runs popeye and kube-score against a
# cluster for the console, and keeps the reports.
#
# popeye and kube-score are built from source (tools/go.mod), because their
# published binaries are built with old Go releases and libraries. kubectl
# comes from its project's own image. Dependabot updates all three: the tools
# through go.mod, kubectl and the base images through the FROM lines.
FROM registry.k8s.io/kubectl:v1.38.0 AS kubectl

FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.25 AS build
ARG TARGETOS TARGETARCH
ENV CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH
WORKDIR /src/tools
COPY tools/go.mod tools/go.sum ./
RUN go mod download
RUN go build -trimpath -ldflags "-s -w" -o /out/popeye github.com/derailed/popeye \
 && go build -trimpath -ldflags "-s -w" -o /out/kube-score github.com/zegl/kube-score/cmd/kube-score
WORKDIR /src/server
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN go build -trimpath -ldflags "-s -w" -o /out/stratos-analyzers .

FROM alpine:3.25

# apk upgrade picks up fixes released after the base image was built.
RUN apk upgrade --no-cache \
 && apk add --no-cache bash ca-certificates \
 && addgroup -g 2000 stratos \
 && adduser -D -u 2000 -G stratos stratos \
 && install -d -o stratos -g stratos /reports

COPY --from=kubectl /bin/kubectl /usr/bin/kubectl
COPY --from=build /out/popeye /out/kube-score /usr/bin/
COPY --from=build /out/stratos-analyzers /stratos-analyzers
COPY scripts/kubescore-runner.sh /scripts/

# kubectl and popeye keep caches under the home folder; only /reports and the
# temporary folder need to be writable.
ENV HOME=/tmp ANALYSIS_REPORTS_DIR=/reports ANALYSIS_SCRIPTS_DIR=/scripts

EXPOSE 8090
USER 2000
CMD ["/stratos-analyzers"]
