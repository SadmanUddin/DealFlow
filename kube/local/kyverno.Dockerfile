FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS build
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
RUN curl -fsSL --retry 3 https://github.com/kyverno/kyverno/archive/f666af06e9bd310c7e730f1523c0430e90371a89.tar.gz -o /tmp/source.tgz \
    && printf '%s  %s\n' 8b6313362d265dab7317f1c9ec75e5a160b2013a1161bef914dcb0ff61f1a58b /tmp/source.tgz | sha256sum --check \
    && tar -xzf /tmp/source.tgz --strip-components=1 -C /src
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    GOTOOLCHAIN=local go get github.com/go-jose/go-jose/v4@v4.1.6 golang.org/x/net@v0.64.0 \
    && GOTOOLCHAIN=local CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" GOGC=30 GOMEMLIMIT=800MiB \
       go build -p 1 -trimpath -ldflags '-s -w' -o /out/kyverno ./cmd/kyverno \
    && GOTOOLCHAIN=local CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" GOGC=30 GOMEMLIMIT=800MiB \
       go build -p 1 -trimpath -ldflags '-s -w' -o /out/kyvernopre ./cmd/kyverno-init
FROM reg.kyverno.io/kyverno/kyverno@sha256:9de49c5416ea536f00a205527197ac048abdf32c5a75d633cd9afff8928f359d AS admission
COPY --from=build /out/kyverno /ko-app/kyverno
USER 65534:65534
FROM reg.kyverno.io/kyverno/kyvernopre@sha256:339067e083430e0c97007541bef9cfdbac89bee13f7228772c77ae8aead14b8b AS init
COPY --from=build /out/kyvernopre /ko-app/kyverno-init
USER 65534:65534
