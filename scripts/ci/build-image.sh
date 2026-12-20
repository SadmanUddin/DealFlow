#!/usr/bin/env bash
set -euo pipefail

image=${1:?Usage: build-image.sh IMAGE PLATFORM REF MODE}
platform=${2:?Missing platform}
ref=${3:?Missing image reference}
mode=${4:?Missing build mode}
case "$image" in
  backend|clamav) dockerfile="$image/Dockerfile" ;;
  frontend) dockerfile=frontend/dockerfile ;;
  *) exit 2 ;;
esac

options=()
# Package repositories change independently of Docker's layer cache. Always run
# runtime OS upgrades while retaining cached application dependency/build stages.
case "$image" in
  frontend|clamav) options+=(--no-cache-filter runtime) ;;
esac
case "$mode" in
  local) options+=(--load --provenance=false) ;;
  candidate)
    options+=(--push --provenance=mode=max "--sbom=generator=${SBOM_GENERATOR:?}"
      --metadata-file "${BUILD_METADATA:?}"
      --label "org.opencontainers.image.source=${GITHUB_SERVER_URL:?}/${GITHUB_REPOSITORY:?}"
      --label "org.opencontainers.image.version=${RELEASE_VERSION:?}"
      --label "org.opencontainers.image.revision=${GITHUB_SHA:?}")
    ;;
  *) exit 2 ;;
esac

if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  cache_scope="dealflow-${mode}-${image}-${platform//[^a-z0-9]/-}"
  options+=(--cache-from "type=gha,scope=$cache_scope")
  if [[ ${GITHUB_REF:-} == refs/heads/main ]]; then
    options+=(--cache-to "type=gha,mode=max,scope=$cache_scope")
  fi
fi
docker buildx build --platform "$platform" --file "$dockerfile" --tag "$ref" "${options[@]}" "$image"
