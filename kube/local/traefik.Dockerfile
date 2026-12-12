FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
RUN curl --fail --silent --show-error --location --retry 3 \
      https://github.com/traefik/traefik/releases/download/v3.8.2/traefik-v3.8.2.src.tar.gz -o /tmp/traefik.tar.gz \
    && printf '%s  %s\n' 279b51c2a98afc5eb2abf25809e23b061d879ee93b74c606ea5f9bb262d9f4ad /tmp/traefik.tar.gz | sha256sum --check \
    && tar -xzf /tmp/traefik.tar.gz -C /src
# Traefik v3.8.2 includes the Go fix and still needs x/net v0.64.0.
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    GOTOOLCHAIN=local go get golang.org/x/net@v0.64.0 \
    && GOTOOLCHAIN=local CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" \
       GOGC=30 GOMEMLIMIT=800MiB go build -p 1 -trimpath \
       -ldflags '-s -w -X github.com/traefik/traefik/v3/pkg/version.Version=v3.8.2' \
       -o /out/traefik ./cmd/traefik

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /out/traefik /usr/local/bin/traefik
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/traefik"]
