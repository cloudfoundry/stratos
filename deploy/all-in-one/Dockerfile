# Thin all-in-one Stratos image.
#
# Reuses the release-built, statically linked (CGO_ENABLED=0) jetstream and
# the prebuilt UI — there is NO in-image source build and no Node/Go toolchain.
# The old deploy/Dockerfile.all-in-one built current source on a leap15_2
# (Node 12) base and broke on the ESM/bun build; this replaces it.
#
# The build context is the staged directory produced by stage-aio.sh:
#   make build frontend
#   make build backend PLATFORM=linux/amd64
#   ./deploy/all-in-one/stage-aio.sh
#   docker build -f deploy/all-in-one/Dockerfile -t stratos-aio dist/aio-package
#
# The payload carries one Linux binary per architecture; TARGETARCH selects
# which becomes ./jetstream, so the same context builds linux/amd64 and
# linux/arm64. A plain `docker build` sets TARGETARCH to the host arch.
#
# One image serves both `docker run` (no VCAP -> HTTPS :5443 with a certificate generated at first start)
# and `cf push -o <image>` (the cloudfoundryhosting plugin detects
# VCAP_APPLICATION -> HTTP on $PORT). Same binary; runtime decides.
FROM alpine:3.25

# git: deploying an application from a Git repository clones it.
# apk upgrade picks up fixes released after the base image was built.
RUN apk upgrade --no-cache \
 && apk add --no-cache ca-certificates git \
 && addgroup -g 2000 jetstream \
 && adduser -D -H -u 2000 -G jetstream jetstream \
 && mkdir -p /srv \
 && chown jetstream:jetstream /srv

WORKDIR /srv

ARG TARGETARCH
COPY --chown=jetstream:jetstream jetstream-linux-${TARGETARCH} ./jetstream
COPY --chown=jetstream:jetstream ui ./ui
COPY --chown=jetstream:jetstream templates ./templates
COPY --chown=jetstream:jetstream plugins.yaml ./plugins.yaml
COPY --chown=jetstream:jetstream config.properties ./config.properties

RUN chmod +x ./jetstream

EXPOSE 5443

USER jetstream
ENTRYPOINT ["./jetstream"]
