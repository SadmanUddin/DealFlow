#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
umask 077
scratch=$(mktemp -d)
load_pid=
drain_node=
cleanup() {
  [[ -z $load_pid ]] || { kill "$load_pid" 2>/dev/null || true; wait "$load_pid" 2>/dev/null || true; }
  [[ -z $drain_node ]] || "${k[@]}" uncordon "$drain_node" >/dev/null 2>&1 || true
  "${k[@]}" delete pod scheduling-probe memory-probe drain-monitor --ignore-not-found --wait=false >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
"${h[@]}" get values dealflow -o json | jq -e '.environment=="local" and .fixture.enabled' >/dev/null || fail 'Isolated fixtures required'
cp "$root/kube/local/values-fixture.yaml" "$scratch/ha.yaml"
cat >> "$scratch/ha.yaml" <<'YAML'
frontend:
  replicas: 2
  pdb: true
backend:
  replicas: 2
  pdb: true
  hpa:
    enabled: true
    min: 2
    max: 3
    cpu: 65
secretRevision: reliability
YAML
"$root/scripts/kubernetes/operate.sh" deploy local "$scratch/ha.yaml"
# Establish an idle baseline so startup or pre-existing scale cannot satisfy the load assertion.
baseline_ready=0
baseline_samples=0
for ((i=0;i<160;i++)); do
  if "${k[@]}" get deployment dealflow-backend -o json | jq -e '.spec.replicas==2 and .status.readyReplicas==2' >/dev/null &&
      "${k[@]}" get hpa dealflow-backend -o json | jq -e 'any(.status.currentMetrics[]?; .resource.name=="cpu" and (.resource.current.averageUtilization | type)=="number" and .resource.current.averageUtilization<65)' >/dev/null; then
    baseline_samples=$((baseline_samples+1))
    if [[ $baseline_samples -ge 3 ]]; then baseline_ready=1; break; fi
  else baseline_samples=0; fi
  sleep 3
done
[[ $baseline_ready == 1 ]] || fail 'HPA did not establish two idle replicas before load'
printf '%s\n' 'Established two idle API replicas before controlled CPU load'
# Load reaches the real health route while the HPA responds to actual CPU metrics.
pod=$("${k[@]}" get pods -l app.kubernetes.io/component=backend -o json | jq -er '.items[] | select(.metadata.deletionTimestamp==null) | .metadata.name' | head -1)
"${k[@]}" exec -i "$pod" -- /usr/local/bin/node --input-type=module - < "$root/kube/local/load.mjs" > "$scratch/load.json" &
load_pid=$!
scaled=0
for ((i=0;i<60;i++)); do
  replicas=$("${k[@]}" get deployment dealflow-backend -o 'jsonpath={.spec.replicas}')
  if [[ $replicas == 3 ]]; then scaled=1; break; fi
  sleep 3
done
[[ $scaled == 1 ]] || fail 'HPA did not scale up under synthetic traffic'
"${k[@]}" rollout status deployment/dealflow-backend --timeout=120s
wait "$load_pid"
load_pid=
jq -e '.requests>=1000 and .failed==0' "$scratch/load.json" >/dev/null
for ((i=0;i<100;i++)); do
  replicas=$("${k[@]}" get deployment dealflow-backend -o 'jsonpath={.spec.replicas}')
  [[ $replicas != 2 ]] || break
  sleep 5
done
[[ $replicas == 2 ]] || fail 'HPA did not return to its minimum after traffic stopped'
printf '%s\n' 'HPA CPU-driven scale-up, successful traffic and stabilized scale-down passed'

# Intentionally unschedulable upgrade must roll back without changing the database.
# Preserve the verified baseline, including the ARM64 fixture's approved scanner child.
if "${h[@]}" upgrade dealflow "$chart" --reuse-values \
    --set-string scheduling.nodeLabels.dealflow-test-unavailable=true --server-side=false \
    --rollback-on-failure --wait --timeout 45s > "$scratch/failed-upgrade.log" 2>&1; then
  fail 'The intentional unschedulable upgrade succeeded'
fi
"${h[@]}" status dealflow -o json | jq -e '.info.status=="deployed"' >/dev/null || fail 'Failed upgrade did not recover automatically to a deployed revision'
"$root/scripts/kubernetes/operate.sh" validate local
printf '%s\n' 'Failed deployment recovered automatically to the previous application revision'

# Impossible requests and a bounded OOM exercise scheduling and cgroup enforcement.
"${k[@]}" get deployment dealflow-backend -o json | jq '{apiVersion:"v1",kind:"Pod",metadata:{name:"scheduling-probe"},spec:.spec.template.spec} |
  .spec.restartPolicy="Never" | .spec.containers[0].resources.requests.memory="512Gi" | .spec.containers[0].resources.limits.memory="512Gi"' |
  "${k[@]}" create -f - >/dev/null
for ((i=0;i<20;i++)); do
  if "${k[@]}" get pod scheduling-probe -o json | jq -e 'any(.status.conditions[]?; .type=="PodScheduled" and .reason=="Unschedulable")' >/dev/null; then break; fi
  sleep 2
done
"${k[@]}" get pod scheduling-probe -o json | jq -e 'any(.status.conditions[]?; .reason=="Unschedulable")' >/dev/null
"${k[@]}" delete pod scheduling-probe --wait=false >/dev/null
"${k[@]}" get deployment dealflow-backend -o json | jq '{apiVersion:"v1",kind:"Pod",metadata:{name:"memory-probe"},spec:.spec.template.spec} |
  .spec.restartPolicy="Never" | .spec.containers[0] |= (del(.startupProbe,.readinessProbe,.livenessProbe,.lifecycle,.env,.envFrom) |
  .command=["/usr/local/bin/node","-e","Buffer.alloc(256*1024*1024,1);setTimeout(()=>{},60000)"] | .args=[] |
  .resources.requests.memory="32Mi" | .resources.limits.memory="64Mi")' |
  "${k[@]}" create -f - >/dev/null
"${k[@]}" wait --for=jsonpath='{.status.phase}'=Failed pod/memory-probe --timeout=90s
"${k[@]}" get pod memory-probe -o json | jq -e '.status.containerStatuses[0].state.terminated.reason=="OOMKilled"' >/dev/null
printf '%s\n' 'Impossible resource requests remained Pending and the memory cgroup enforced its limit'

nodes=$("${k[@]}" get nodes -o json | jq '.items|length')
if [[ $nodes -gt 1 ]]; then
  "${k[@]}" get pods -l app.kubernetes.io/component=backend -o json |
    jq -e '[.items[] | select(.metadata.deletionTimestamp==null) | .spec.nodeName] | unique | length>=2' >/dev/null
  drain_node=$("${k[@]}" get pods -l app.kubernetes.io/component=backend -o json | jq -er '[.items[] | select(.metadata.deletionTimestamp==null) | .spec.nodeName | select(.!="dealflow-test-control-plane")] | first')
  # Observe Service availability continuously from a pod outside the drained node.
  "${k[@]}" get deployment dealflow-backend -o json | jq '{apiVersion:"v1",kind:"Pod",
    metadata:{name:"drain-monitor",labels:{"app.kubernetes.io/instance":"dealflow","app.kubernetes.io/component":"test"}},
    spec:.spec.template.spec} | .spec.nodeName="dealflow-test-control-plane" | .spec.restartPolicy="Never" |
    .spec.containers[0] |= (del(.startupProbe,.readinessProbe,.livenessProbe,.lifecycle,.env,.envFrom) |
      .command=["/usr/local/bin/node","--input-type=module","-e",
        "const end=Date.now()+90000;let count=0;while(Date.now()<end){const r=await fetch(\"http://dealflow-backend:3000/health\",{signal:AbortSignal.timeout(3000)});if(!r.ok)process.exit(1);await r.arrayBuffer();count++;await new Promise(r=>setTimeout(r,100))}console.log(count)"] | .args=[])' |
      "${k[@]}" create -f - >/dev/null
  "${k[@]}" wait --for=condition=Ready pod/drain-monitor --timeout=90s
  "${k[@]}" drain "$drain_node" --ignore-daemonsets --delete-emptydir-data --timeout=180s
  "${k[@]}" rollout status deployment/dealflow-backend --timeout=180s
  "${k[@]}" -n dealflow-ingress rollout status deployment/dealflow-ingress-traefik --timeout=180s
  "${h[@]}" test dealflow --timeout 120s
  "${k[@]}" wait --for=jsonpath='{.status.phase}'=Succeeded pod/drain-monitor --timeout=150s
  "${k[@]}" uncordon "$drain_node"
  drain_node=
  printf '%s\n' 'Multi-node pod spread, PDB-aware node drain and API rescheduling passed'
else
  printf '%s\n' 'SKIPPED: multi-node drain requires the opt-in multi-node profile'
fi
# Retained local-path storage survives pod restarts; it cannot fail over to another node.
pvc=$("${k[@]}" get pvc signatures-dealflow-clamav-0 -o 'jsonpath={.metadata.uid}')
"${k[@]}" exec dealflow-clamav-0 -c clamd -- sh -ec 'sha256sum /var/lib/clamav/main.cvd' > "$scratch/before.sha"
if [[ $nodes -gt 1 ]]; then
  drain_node=dealflow-test-control-plane
  "${k[@]}" cordon "$drain_node"
fi
"${k[@]}" delete pod dealflow-clamav-0 --wait=true
if [[ $nodes -gt 1 ]]; then
  for ((i=0;i<30;i++)); do
    if "${k[@]}" get pod dealflow-clamav-0 -o json | jq -e 'any(.status.conditions[]?; .reason=="Unschedulable")' >/dev/null; then break; fi
    sleep 2
  done
  "${k[@]}" get pod dealflow-clamav-0 -o json | jq -e 'any(.status.conditions[]?; .reason=="Unschedulable")' >/dev/null
  "${k[@]}" uncordon "$drain_node"
  drain_node=
  printf '%s\n' 'Local-path PVC correctly prevented ClamAV failover while its node was cordoned'
fi
"${k[@]}" rollout status statefulset/dealflow-clamav --timeout=240s
[[ $("${k[@]}" get pvc signatures-dealflow-clamav-0 -o 'jsonpath={.metadata.uid}') == "$pvc" ]]
"${k[@]}" exec dealflow-clamav-0 -c clamd -- sh -ec 'sha256sum /var/lib/clamav/main.cvd' > "$scratch/after.sha"
cmp "$scratch/before.sha" "$scratch/after.sha"
# Aggregated metrics may briefly lag a rollout or node eviction; require recovery.
metrics_ready=0
for ((i=0;i<30;i++)); do
  if "${k[@]}" top pods --containers > "$scratch/resources.txt" 2>&1; then metrics_ready=1; break; fi
  sleep 3
done
[[ $metrics_ready == 1 ]] || fail 'Container resource metrics did not recover'
cat "$scratch/resources.txt"
printf '%s\n' 'ClamAV retained its PVC and signature database across pod recovery'
