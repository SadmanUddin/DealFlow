#!/usr/bin/env bash
set -euo pipefail

version=0.76.2
archive="trivy_${version}_Linux-64bit.tar.gz"
# Aqua Security's published SHA256 for the Linux x86-64 release asset.
checksum=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
curl --fail --silent --show-error --location --retry 3 \
  "https://github.com/aquasecurity/trivy/releases/download/v$version/$archive" -o "$dir/$archive"
(cd "$dir" && printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check)
tar -xzf "$dir/$archive" -C "$dir" trivy
install -m 0755 "$dir/trivy" "${RUNNER_TEMP:?}/trivy"
printf '%s\n' "$RUNNER_TEMP" >> "${GITHUB_PATH:?}"
