#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
"$root/scripts/kubernetes/verify-release.sh" "${1:-$release_record}" > "$scratch/record.json"
for component in backend frontend clamav; do
  image=$(jq -er --arg component "$component" '.images[$component]' "$scratch/record.json")
  docker buildx imagetools inspect --raw "$image" > "$scratch/index.json"
  [[ sha256:$(sha256 "$scratch/index.json") == "${image#*@}" ]] || fail "$component OCI index digest mismatch"
  platforms='["amd64","arm64"]'
  [[ $component != clamav ]] || platforms='["amd64"]'
  jq -e --argjson expected "$platforms" '
    .mediaType == "application/vnd.oci.image.index.v1+json" and
    ([.manifests[] | select(.platform.os=="linux") | .platform.architecture] | sort) == $expected
  ' "$scratch/index.json" >/dev/null || fail "Unexpected runnable platforms for $component"
  printf '%s index and platforms verified\n' "$component"
done
