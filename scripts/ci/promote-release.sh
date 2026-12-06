#!/usr/bin/env bash
set -euo pipefail

record=${1:?Usage: promote-release.sh RELEASE.json}
jq -e -f scripts/release-record.jq "$record" >/dev/null
version=$(jq -r '.version' "$record")
revision=$(jq -r '.commit' "$record")
run_id=$(jq -r '.run_id' "$record")
refs=$(jq -er '.images[]' "$record")

# Compare the secret key's derived public key to the committed trust anchor.
private_key=${COSIGN_PRIVATE_KEY:?Missing encrypted signing key}
password=${COSIGN_PASSWORD:?Missing signing key password}
unset COSIGN_PRIVATE_KEY COSIGN_PASSWORD
actual=$(COSIGN_PRIVATE_KEY=$private_key COSIGN_PASSWORD=$password cosign public-key --key env://COSIGN_PRIVATE_KEY | openssl pkey -pubin -outform DER | openssl dgst -sha256)
expected=$(openssl pkey -pubin -in security/cosign.pub -outform DER | openssl dgst -sha256)
[[ $actual == "$expected" ]] || { echo "Signing key does not match the repository trust anchor" >&2; exit 1; }

# Never overwrite an existing version or SHA with a different digest. Refuse to
# proceed on registry errors other than missing manifests.
check_tag() {
  local tag=$1 expected_digest=$2 output
  if output=$(docker buildx imagetools inspect "$tag" --format '{{.Manifest.Digest}}' 2>&1); then
    [[ $output == "$expected_digest" ]] || { echo "Release tag already exists: $tag" >&2; return 1; }
  elif [[ $output != *'not found'* && $output != *'MANIFEST_UNKNOWN'* ]]; then
    printf '%s\n' "$output" >&2
    return 1
  fi
}
while IFS= read -r ref; do
  for tag in "$version" "sha-$revision"; do
    check_tag "${ref%@*}:$tag" "${ref#*@}"
  done
done <<< "$refs"

while IFS= read -r ref; do
  role=${ref#ghcr.io/sadmanuddin/dealflow-}
  COSIGN_PRIVATE_KEY=$private_key COSIGN_PASSWORD=$password cosign sign --yes \
    --key env://COSIGN_PRIVATE_KEY --signing-config security/cosign-signing-config.json \
    --registry-referrers-mode=legacy -a "image-role=${role%@*}" \
    -a "release-version=$version" -a "source-revision=$revision" -a "release-run-id=$run_id" "$ref"
done <<< "$refs"
unset private_key password
scripts/verify-images.sh "$record"

while IFS= read -r ref; do
  for tag in "$version" "sha-$revision"; do
    alias_ref="${ref%@*}:$tag"
    docker buildx imagetools create --prefer-index=false --tag "$alias_ref" "$ref"
    [[ $(docker buildx imagetools inspect "$alias_ref" --format '{{.Manifest.Digest}}') == "${ref#*@}" ]]
  done
done <<< "$refs"
