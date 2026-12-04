#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$ROOT_DIR"

echo "Starting DealFlow deployment..."

echo "Verifying container images..."

"$ROOT_DIR/scripts/verify-images.sh"

echo "Security verification passed."

echo "Pulling verified container images..."

docker compose -f compose.yml -f compose.registry.yml pull

echo "Starting DealFlow containers..."

docker compose -f compose.yml -f compose.registry.yml up -d --no-build --wait --wait-timeout 420

echo "DealFlow deployment completed successfully."

docker compose -f compose.yml -f compose.registry.yml ps