#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
record=${1:?Usage: verify-images.sh RELEASE.json}
for command in jq cosign; do
  command -v "$command" >/dev/null || { echo "Required command missing: $command" >&2; exit 1; }
done
key="$root/security/cosign.pub"
[[ -s $key && -r $key ]] || { echo "Trusted Cosign key unavailable" >&2; exit 1; }

# Slurp and bind a single validated record so multiple JSON documents cannot pass.
release=$(jq -ces 'if length == 1 then .[0] else error("Expected one release object") end' "$record")
if ! jq -e -f "$root/scripts/release-record.jq" <<< "$release" >/dev/null; then
  echo "Invalid release record or unpinned/unexpected image" >&2
  exit 1
fi
version=$(jq -r '.version' <<< "$release")
commit=$(jq -r '.commit' <<< "$release")
run_id=$(jq -r '.run_id' <<< "$release")

for service in backend frontend clamav; do
  image=$(jq -r --arg service "$service" '.images[$service]' <<< "$release")
  echo "Verifying $image"
  # Key verification and digest/annotation claims are mandatory. Rekor was
  # intentionally excluded from the private signing trust model.
  cosign verify --key "$key" --insecure-ignore-tlog=true \
    -a "image-role=$service" \
    -a "release-version=$version" -a "source-revision=$commit" -a "release-run-id=$run_id" \
    "$image" >/dev/null
done
