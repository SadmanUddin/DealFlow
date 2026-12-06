#!/usr/bin/env bash
set -euo pipefail

export SMOKE_BACKEND_IMAGE=${1:?Usage: smoke.sh BACKEND FRONTEND CLAMAV}
frontend=${2:?Missing frontend image}
clamav=${3:?Missing ClamAV image}
project="dealflow-smoke-${GITHUB_RUN_ID:-local}-$$"
override=$(mktemp)
# Image references enter through JSON strings so they cannot inject Compose keys.
jq -n --arg backend "$SMOKE_BACKEND_IMAGE" --arg frontend "$frontend" --arg clamav "$clamav" '
  {services: {"dealflow-backend": {image: $backend},
              "dealflow-worker": {image: $backend},
              "dealflow-frontend": {image: $frontend},
              clamav: {image: $clamav}}}' > "$override"
compose=(docker compose --env-file scripts/ci/smoke.env -p "$project"
  -f compose.yml -f scripts/ci/compose.smoke.yml -f "$override")

cleanup() {
  local status=$?
  if (( status != 0 )); then
    "${compose[@]}" ps -a >&2 || true
    "${compose[@]}" logs --tail=80 >&2 || true
  fi
  "${compose[@]}" down -v --remove-orphans >&2 || true
  rm -f "$override"
}
trap cleanup EXIT
"${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 420

"${compose[@]}" exec -T dealflow-backend node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
const get = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200);
  return response;
};
assert.equal((await (await get('http://127.0.0.1:3000/health')).json()).status, 'OK');
assert.equal((await (await get('http://127.0.0.1:3000/ready')).json()).status, 'ready');
assert.match(await (await get('http://dealflow-frontend:8080/')).text(), /<html/i);
assert.match((await (await get('http://dealflow-frontend:8080/api/')).json()).message, /api is running/i);
for (let attempts = 0; attempts < 20; attempts += 1) {
  const status = await (await get('http://db-stub:8081/status')).json();
  if (status.workerQueries > 0) process.exit(0);
  await new Promise(resolve => setTimeout(resolve, 500));
}
throw new Error('Worker did not poll the outbox');
JS

"${compose[@]}" exec -T dealflow-worker node --input-type=module - < scripts/ci/clamav-smoke.mjs

for service in dealflow-backend dealflow-worker dealflow-frontend clamav; do
  id=$("${compose[@]}" ps -q "$service")
  docker inspect "$id" | jq -e '.[0] |
    (.Config.User | test("^[1-9][0-9]*:[1-9][0-9]*$")) and
    (.HostConfig | .ReadonlyRootfs and (.CapDrop | index("ALL") != null)
      and (.SecurityOpt | index("no-new-privileges:true") != null)
      and (.Privileged | not) and .Memory > 0 and .NanoCpus > 0 and .PidsLimit > 0)' >/dev/null
  case "$service" in
    dealflow-backend|dealflow-worker)
      "${compose[@]}" exec -T "$service" node -e         'process.stdout.write(require("node:fs").readFileSync("/proc/1/status"))' ;;
    *) "${compose[@]}" exec -T "$service" cat /proc/1/status ;;
  esac | awk '
    $1 == "Uid:" { nonroot = $2 > 0 }
    $1 == "CapEff:" { no_caps = $2 ~ /^0+$/ }
    $1 == "NoNewPrivs:" { locked = $2 == 1 }
    END { exit !(nonroot && no_caps && locked) }'
done

worker=$("${compose[@]}" ps -q dealflow-worker)
"${compose[@]}" stop dealflow-worker
docker inspect "$worker" | jq -e '.[0].State | .ExitCode == 0 and (.OOMKilled | not)' >/dev/null
worker_logs=$("${compose[@]}" logs --no-color dealflow-worker)
grep -Fq 'Outbox worker shutdown requested' <<< "$worker_logs"
grep -Fq 'Outbox worker stopped' <<< "$worker_logs"
echo "Container smoke checks passed"
