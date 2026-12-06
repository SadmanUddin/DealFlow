#!/usr/bin/env bash
set -euo pipefail

name=${1:?Missing image name}
digest=${2:?Missing image digest}
destination=${3:?Missing output directory}
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]]
case "$name" in
  backend|frontend) platforms='["amd64","arm64"]' ;;
  clamav) platforms='["amd64"]' ;;
  *) exit 2 ;;
esac
repo="ghcr.io/sadmanuddin/dealflow-$name"
mkdir -p "$destination"
docker buildx imagetools inspect --raw "$repo@$digest" > "$destination/index.json"
jq -e --argjson expected "$platforms" '
  .mediaType == "application/vnd.oci.image.index.v1+json" and
  (.manifests | map(select(.platform.os == "linux") | .platform.architecture) | sort) == $expected and
  (.manifests | all(.digest | test("^sha256:[a-f0-9]{64}$"))) and
  (.manifests | all(.platform.os == "linux" or
    (.platform.os == "unknown" and .platform.architecture == "unknown" and
     .annotations["vnd.docker.reference.type"] == "attestation-manifest")))
' "$destination/index.json" >/dev/null

for arch in $(jq -r '.[]' <<< "$platforms"); do
  child=$(jq -er --arg arch "$arch" '.manifests[] |
    select(.platform.os == "linux" and .platform.architecture == $arch) | .digest' "$destination/index.json")
  attestation=$(jq -er --arg child "$child" '.manifests[] |
    select(.annotations["vnd.docker.reference.digest"] == $child) | .digest' "$destination/index.json")
  [[ $attestation =~ ^sha256:[a-f0-9]{64}$ ]]
  docker buildx imagetools inspect --raw "$repo@$attestation" > "$destination/attestation-$arch.json"
  jq -e '[.layers[].annotations["in-toto.io/predicate-type"]] |
    index("https://spdx.dev/Document") != null and
    (index("https://slsa.dev/provenance/v0.2") != null or index("https://slsa.dev/provenance/v1") != null)
  ' "$destination/attestation-$arch.json" >/dev/null
  scripts/ci/scan.sh "$destination/trivy-$arch.json" image --image-src remote \
    --scanners vuln,secret --image-config-scanners secret --platform "linux/$arch" "$repo@$child"
  jq -e --arg arch "$arch" '.Metadata.ImageConfig.architecture == $arch' "$destination/trivy-$arch.json" >/dev/null
  trivy convert --format cyclonedx --output "$destination/sbom-$arch.cdx.json" "$destination/trivy-$arch.json"
done
scripts/ci/security-gate.sh "$destination"/trivy-*.json
printf '%s\n' "$digest" > "$destination/digest.txt"
