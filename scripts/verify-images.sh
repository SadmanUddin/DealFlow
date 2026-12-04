#!/usr/bin/env bash

set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PUBLIC_KEY="$ROOT_DIR/security/cosign.pub"

cd "$ROOT_DIR"
if ! command -v cosign >/dev/null 2>&1; then
    echo "Error: Cosign is not installed." >&2
    exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
    echo "Error: Docker Compose is not available." >&2
    exit 1
fi

if [[ ! -r "$PUBLIC_KEY" ]]; then
    echo "Error: Public key is missing or unreadable." >&2
    exit 1
fi

echo "All prerequisites satisfied."

IMAGES="$(docker compose -f compose.yml -f compose.registry.yml config --images | sort -u)"

if [[ -z "$IMAGES" ]]; then
    echo "Error: No container images found." >&2
    exit 1
fi

echo "Images to verify:"
echo "$IMAGES"
while IFS= read -r IMAGE; do

    if [[ ! "$IMAGE" =~ @sha256:[a-f0-9]{64}$ ]]; then
        echo "Error: Image is not pinned to a SHA256 digest: $IMAGE" >&2
        exit 1
    fi

    echo "Digest check passed: $IMAGE"
    echo "Verifying signature: $IMAGE"

    if ! cosign verify \
        --key "$PUBLIC_KEY" \
        --insecure-ignore-tlog=true \
        "$IMAGE" > /dev/null; then

        echo "Error: Signature verification failed: $IMAGE" >&2
        exit 1
    fi

    echo "Signature verified successfully."

done <<< "$IMAGES"
echo "All container images verified successfully."