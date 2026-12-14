#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
umask 077
scratch=$(mktemp -d)
forward_pid=
worker_paused=0
bad_job=
cleanup() {
  if [[ -n $bad_job ]]; then
    "${k[@]}" delete -f "$scratch/bad-job.yaml" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  fi
  if [[ $worker_paused == 1 ]]; then
    "${k[@]}" scale deployment/dealflow-worker --replicas=1 >/dev/null 2>&1 || true
  fi
  if [[ -n $forward_pid ]]; then
    kill "$forward_pid" 2>/dev/null || true
    wait "$forward_pid" 2>/dev/null || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
api() {
  curl --noproxy '*' -fsS --max-time 4 -H 'Host: dealflow.test:8080' http://127.0.0.1:8080/api >/dev/null
}
postgres() {
  "${k[@]}" exec -i deploy/dealflow-postgres --     psql -XAtq -v ON_ERROR_STOP=1 -U dealflow_fixture -d dealflow_kube_test
}
pod_of() { "${k[@]}" get pod -l "app.kubernetes.io/component=$1,app.kubernetes.io/instance=dealflow" -o json |
  jq -er '[.items[] | select(.metadata.deletionTimestamp==null)] | first.metadata.name'; }
healthy_replicas() {
  "${k[@]}" get deployment dealflow-backend -o json |
    jq -e --argjson count "$1" '.status.readyReplicas == $count' >/dev/null
}
wait_replicas() {
  for ((i=0;i<60;i++)); do
    if healthy_replicas "$1"; then return; fi
    sleep 2
  done
  fail "Backend did not reach $1 ready replicas"
}

# Guard the test harness before it issues fixture SQL or scales workloads.
[[ $("${k[@]}" get deploy dealflow-postgres -o 'jsonpath={.spec.template.metadata.labels.dealflow\.io/fixture}') == postgres ]] ||
  fail "The isolated PostgreSQL fixture is required"
"${h[@]}" get values dealflow -o json | jq -e '.environment == "local" and .fixture.enabled == true' >/dev/null ||
  fail "The installed release is not the isolated fixture profile"
revision=$("${h[@]}" history dealflow -o json | jq -er 'map(select(.status=="deployed")) | last.revision')
"${k[@]}" -n kube-system rollout status daemonset/calico-node --timeout=180s
"${k[@]}" -n dealflow-ingress rollout status deployment/dealflow-ingress-traefik --timeout=180s
if [[ ${DEALFLOW_REUSE_PORT_FORWARD:-0} != 1 ]]; then
  "${k[@]}" -n dealflow-ingress port-forward --address 127.0.0.1 svc/dealflow-ingress-traefik 8080:80     > "$scratch/port-forward.log" 2>&1 &
  forward_pid=$!
fi
for ((i=0;i<20;i++)); do
  if api 2>/dev/null; then break; fi
  sleep 1
done
api || fail "Could not reach the local Traefik ingress on port 8080"

# Change a real ConfigMap setting and validate HPA metrics during a second rollout.
cp "$root/kube/local/values-fixture.yaml" "$scratch/scaled.yaml"
cat >> "$scratch/scaled.yaml" <<'YAML'
backend:
  hpa:
    enabled: true
    min: 2
    max: 3
YAML
sed 's/^config:$/config:\
  outboxBatchSize: 3/' "$scratch/scaled.yaml" > "$scratch/scaled-config.yaml"
"$root/scripts/kubernetes/operate.sh" deploy local "$scratch/scaled-config.yaml"
wait_replicas 2
for ((i=0;i<30;i++)); do
  if "${k[@]}" get hpa dealflow-backend -o json |
      jq -e 'any(.status.currentMetrics[]?; (.resource.current.averageUtilization | type) == "number")' >/dev/null; then
    break
  fi
  sleep 3
done
"${k[@]}" get hpa dealflow-backend -o json |
  jq -e 'any(.status.currentMetrics[]?; (.resource.current.averageUtilization | type) == "number")' >/dev/null
printf '%s\n' 'Rolling upgrade, two ready API replicas and HPA CPU metrics passed'
node "$root/kube/local/api-test.mjs" "$local_config"

for component in backend worker; do
  "${k[@]}" exec -i "deployment/dealflow-$component" -- /usr/local/bin/node --input-type=module -     < "$root/kube/local/socket-test.mjs"
done
printf '%s\n' 'Calico allowed worker-to-scanner DNS and PING and blocked the API-to-scanner socket'

check_proc() {
  awk '
    $1=="Uid:" { nonroot=$2>0 }
    $1=="CapEff:" { no_caps=$2~/^0+$/ }
    $1=="NoNewPrivs:" { locked=$2==1 }
    $1=="Seccomp:" { filtered=$2==2 }
    $5=="/" && $6~/^ro(,|$)/ { readonly=1 }
    END { exit !(nonroot && no_caps && locked && filtered && readonly) }
  '
}
for component in backend worker frontend clamav; do
  pod=$(pod_of "$component")
  case "$component" in
    backend|worker)
      "${k[@]}" exec "$pod" -- /usr/local/bin/node -e         'const fs=require("node:fs"); if(fs.existsSync("/var/run/secrets/kubernetes.io/serviceaccount/token"))process.exit(1); for(const file of ["status","mountinfo"])process.stdout.write(fs.readFileSync("/proc/1/"+file))' | check_proc ;;
    frontend|clamav)
      container=$component
      [[ $component != clamav ]] || container=clamd
      "${k[@]}" exec "$pod" -c "$container" -- /bin/sh -ec         'test ! -e /var/run/secrets/kubernetes.io/serviceaccount/token; cat /proc/1/status /proc/1/mountinfo' | check_proc ;;
  esac
  [[ $("${k[@]}" auth can-i get secrets --as="system:serviceaccount:dealflow-test:dealflow-$component") == no ]] ||
    fail "Unexpected Secret RBAC for $component"
done
printf '%s\n' 'Effective non-root UID, no capabilities, no privilege escalation, seccomp, read-only root and workload RBAC passed'

worker=$(pod_of worker)
old_restarts=$("${k[@]}" get pod "$worker" -o 'jsonpath={.status.containerStatuses[0].restartCount}')
"${k[@]}" exec "$worker" -- /usr/local/bin/node -e "process.kill(1,'SIGTERM')"
for ((i=0;i<40;i++)); do
  restarts=$("${k[@]}" get pod "$worker" -o 'jsonpath={.status.containerStatuses[0].restartCount}')
  if [[ $restarts -gt $old_restarts ]]; then break; fi
  sleep 2
done
[[ $restarts -gt $old_restarts ]]
"${k[@]}" get pod "$worker" -o json |
  jq -e '.status.containerStatuses[0].lastState.terminated.exitCode == 0' >/dev/null
"${k[@]}" logs "$worker" --previous > "$scratch/worker.log"
grep -Fq 'Outbox worker shutdown requested' "$scratch/worker.log"
grep -Fq 'Outbox worker stopped' "$scratch/worker.log"
"${k[@]}" wait --for=condition=Ready "pod/$worker" --timeout=90s
printf '%s\n' 'Worker handled SIGTERM, exited zero and restarted'

api_pod=$(pod_of backend)
"${k[@]}" delete "pod/$api_pod" --wait=true
api
wait_replicas 2
printf '%s\n' 'Backend pod deletion preserved routing and restored two replicas'

# Exercise the real SKIP LOCKED query concurrently through two API pod processes.
event_id=$(printf "INSERT INTO public.outbox_events (event_key,type,payload,available_at) VALUES ('kube-test:'||gen_random_uuid(),'listing.published','{}',now()+interval '1 hour') RETURNING id;\n" | postgres)
[[ $event_id =~ ^[0-9]+$ ]]
"${k[@]}" scale deployment/dealflow-worker --replicas=0
worker_paused=1
"${k[@]}" wait --for=delete "pod/$worker" --timeout=90s
printf 'UPDATE public.outbox_events SET available_at=now() WHERE id=%s;\n' "$event_id" | postgres
claim_code='const {claimOutboxBatch}=await import("/app/src/services/outbox.service.js"); console.log((await claimOutboxBatch(1,{eventId:Number(process.argv[1])})).length)'
pods=$("${k[@]}" get pods -l app.kubernetes.io/component=backend -o json |
  jq -er '[.items[] | select(.metadata.deletionTimestamp==null and any(.status.conditions[]; .type=="Ready" and .status=="True")) | .metadata.name] | .[]')
first=$(sed -n '1p' <<< "$pods")
second=$(sed -n '2p' <<< "$pods")
[[ -n $first && -n $second && $first != "$second" ]]
"${k[@]}" exec "$first" -- /usr/local/bin/node --import=/app/fixture/neon-endpoint.mjs --input-type=module -e "$claim_code" "$event_id" > "$scratch/claim1" &
first_claim=$!
"${k[@]}" exec "$second" -- /usr/local/bin/node --import=/app/fixture/neon-endpoint.mjs --input-type=module -e "$claim_code" "$event_id" > "$scratch/claim2" &
second_claim=$!
wait "$first_claim"
wait "$second_claim"
[[ $(sort "$scratch/claim1" "$scratch/claim2" | paste -sd, -) == 0,1 ]]
[[ $(printf 'SELECT attempts FROM public.outbox_events WHERE id=%s;\n' "$event_id" | postgres) == 1 ]]
printf "UPDATE public.outbox_events SET status='quarantined',quarantined_at=now(),locked_at=NULL,lock_token=NULL WHERE id=%s;\n" "$event_id" | postgres
"${k[@]}" scale deployment/dealflow-worker --replicas=1
worker_paused=0
printf '%s\n' 'Concurrent real PostgreSQL outbox claims assigned one lease and one attempt'

# Force a SQL failure after a write inside the migration transaction.
jq '{release:.}' "$release_record" > "$scratch/release.json"
commit=$(jq -er .commit "$release_record")
node "$root/scripts/kubernetes/migration-bundle.mjs" "$commit" | sed '$d' > "$scratch/failure.sql"
printf 'CREATE TABLE public.kube_migration_rollback_probe(id integer);\nSELECT deliberately_missing_kube_function(); -- %s\nCOMMIT;\n' "$(openssl rand -hex 8)" >> "$scratch/failure.sql"
bad_sha=$(sha256 "$scratch/failure.sql")
"${h[@]}" template dealflow "$chart" -f "$root/kube/local/values-fixture.yaml" -f "$scratch/release.json" \
  --show-only templates/migration.yaml --set migration.enabled=true --set-string migration.bundleSha="$bad_sha" \
  --set-string migration.targetRevision="$bad_sha" --set-file migration.sql="$scratch/failure.sql" > "$scratch/bad-job.yaml"
bad_job=$("${k[@]}" create --dry-run=client -f "$scratch/bad-job.yaml" -o name | sed -n 's|^job.batch/||p')
[[ -n $bad_job ]]
"${k[@]}" apply --server-side -f "$scratch/bad-job.yaml" >/dev/null
"${k[@]}" wait --for=condition=Failed "job/$bad_job" --timeout=100s
[[ $(printf "SELECT to_regclass('public.kube_migration_rollback_probe') IS NULL;\n" | postgres) == t ]]
[[ $(printf 'SELECT count(*) FROM drizzle.__drizzle_migrations;\n' | postgres) == "$(git -C "$root" show "$commit:backend/drizzle/meta/_journal.json" | jq '.entries | length')" ]]
printf '%s\n' 'Failed migration Job rolled back its write and left the trusted ledger intact'

"$root/scripts/kubernetes/operate.sh" rollback local "$root/kube/local/values-fixture.yaml" "$release_record" "$revision" schema-compatible
wait_replicas 1
api
# Aggregated metrics may briefly lag a rollout or node eviction; require recovery.
metrics_ready=0
for ((i=0;i<30;i++)); do
  if "${k[@]}" top pods --containers > "$scratch/resources.txt" 2>&1; then metrics_ready=1; break; fi
  sleep 3
done
[[ $metrics_ready == 1 ]] || fail 'Container resource metrics did not recover'
cat "$scratch/resources.txt"
printf '%s\n' 'Verified Helm rollback restored the previous application revision'
