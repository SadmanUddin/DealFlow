#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
record=${1:?Usage: deploy.sh RELEASE.json}
state=${DEALFLOW_DEPLOY_STATE_DIR:?Set DEALFLOW_DEPLOY_STATE_DIR to a dedicated absolute path}
project=${DEALFLOW_COMPOSE_PROJECT:?Set DEALFLOW_COMPOSE_PROJECT to the target Compose project}
migration_commit=${DEALFLOW_SCHEMA_APPROVED_COMMIT:?Set the commit approved after migration review}
trusted_key_hash=${DEALFLOW_TRUSTED_KEY_SHA256:?Set the operator-approved SHA256 of security/cosign.pub}
[[ $state == /* && $project =~ ^[a-z0-9][a-z0-9_-]*$ && $trusted_key_hash =~ ^[a-f0-9]{64}$ ]] || exit 2
for command in jq docker curl flock git openssl; do
  command -v "$command" >/dev/null || { echo "Required command missing: $command" >&2; exit 1; }
done
docker compose version >/dev/null
key_hash=$(openssl dgst -sha256 -r "$root/security/cosign.pub")
[[ ${key_hash%% *} == "$trusted_key_hash" ]] ||
  { echo "Release key differs from the operator-approved trust anchor" >&2; exit 1; }
[[ -s $root/backend/.env ]] || { echo "Missing backend/.env on the target" >&2; exit 1; }
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || { echo "A deployment is already running" >&2; exit 1; }

snapshot=$(mktemp "$state/.release.XXXXXXXX")
resolved=""
trap 'rm -f "$snapshot" "$resolved"' EXIT
resolved=$(mktemp "$state/.compose.XXXXXXXX")
cp "$record" "$snapshot"
"$root/scripts/verify-images.sh" "$snapshot"

commit=$(jq -r '.commit' "$snapshot")
if ! [[ "$commit" == "$migration_commit" && "$commit" == "$(git -C "$root" rev-parse HEAD)" ]]; then
  echo "Checked-out commit and schema approval must match the signed release" >&2
  exit 1
fi
if ! git -C "$root" diff --quiet "$commit" -- compose.yml compose.registry.yml scripts security backend/drizzle; then
  echo "Deployment files differ from the approved release commit" >&2
  exit 1
fi

export DEALFLOW_BACKEND_IMAGE DEALFLOW_FRONTEND_IMAGE DEALFLOW_CLAMAV_IMAGE
DEALFLOW_BACKEND_IMAGE=$(jq -r '.images.backend' "$snapshot")
DEALFLOW_FRONTEND_IMAGE=$(jq -r '.images.frontend' "$snapshot")
DEALFLOW_CLAMAV_IMAGE=$(jq -r '.images.clamav' "$snapshot")
cd "$root"
compose=(docker compose --env-file /dev/null -p "$project" -f compose.yml -f compose.registry.yml)
"${compose[@]}" config --no-env-resolution --format json > "$resolved"
jq -e --arg b "$DEALFLOW_BACKEND_IMAGE" --arg f "$DEALFLOW_FRONTEND_IMAGE" --arg c "$DEALFLOW_CLAMAV_IMAGE" '
    .services | keys == ["clamav", "dealflow-backend", "dealflow-frontend", "dealflow-worker"] and
    .["dealflow-backend"].image == $b and .["dealflow-worker"].image == $b and
    .["dealflow-frontend"].image == $f and .clamav.image == $c and
    all(.[]; .build == null and .pull_policy == "never")' "$resolved" >/dev/null
jq -e -f scripts/ci/compose-policy.jq "$resolved" >/dev/null
compose=(docker compose --env-file /dev/null --project-directory "$root" -p "$project" -f "$resolved")
"${compose[@]}" config --quiet
"${compose[@]}" pull --policy always

# Validate production configuration in the exact verified image with no network.
docker run --rm --pull never --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --env-file backend/.env \
  -e CLAMAV_HOST=clamav --entrypoint /usr/local/bin/node "$DEALFLOW_BACKEND_IMAGE" \
  --input-type=module -e '
    import { getEnvironment } from "./src/config/env.js";
    try { if (getEnvironment().NODE_ENV !== "production") process.exit(1); }
    catch { process.exit(1); }' ||
  { echo "Backend production environment validation failed" >&2; exit 1; }

# Leave durable evidence of an attempted rollout even if health checks fail.
cp "$snapshot" "$state/pending.json.tmp"
mv "$state/pending.json.tmp" "$state/pending.json"
"${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 420

probe=(curl --fail --silent --show-error --max-time 5 --retry 5 --retry-connrefused --retry-max-time 30)
"${probe[@]}" http://127.0.0.1:3000/health |
  jq -e '.status == "OK"' >/dev/null
"${probe[@]}" http://127.0.0.1:3000/ready |
  jq -e '.status == "ready"' >/dev/null
"${probe[@]}" http://127.0.0.1:8080/ >/dev/null
"${probe[@]}" http://127.0.0.1:8080/api/ |
  jq -e '.message | test("api is running"; "i")' >/dev/null

worker=$("${compose[@]}" ps -q dealflow-worker)
started=$(docker inspect --format '{{.State.StartedAt}}' "$worker")
probe_started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
deadline=$((SECONDS + 120))
while :; do
  [[ $(docker inspect --format '{{.State.Running}} {{.State.StartedAt}}' "$worker") == "true $started" ]] ||
    { echo "Worker exited or restarted" >&2; exit 1; }
  logs=$(docker logs --since "$probe_started" --tail 200 "$worker" 2>&1)
  [[ $logs != *'Outbox worker batch failed'* ]] ||
    { echo "Worker reported a polling failure" >&2; exit 1; }
  [[ $logs != *'Outbox worker healthy'* ]] || break
  (( SECONDS < deadline )) || { echo "Worker heartbeat timed out" >&2; exit 1; }
  sleep 2
done

if [[ -f $state/current.json ]] && ! cmp -s "$state/current.json" "$snapshot"; then
  cp "$state/current.json" "$state/previous.json.tmp"
  mv "$state/previous.json.tmp" "$state/previous.json"
fi
mv "$snapshot" "$state/current.json"
rm -f "$state/pending.json"
echo "Verified rollout healthy for $commit"
