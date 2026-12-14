#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
action=${1:-}
environment=${2:-}
operator_values=${3:-}
record=${4:-$release_record}
case "$environment" in
  local)
    local_target
    operator_values=${operator_values:-"$root/kube/local/values-fixture.yaml"}
    ;;
  staging)
    [[ -n ${DEALFLOW_STAGING_KUBECONFIG:-} && -f $DEALFLOW_STAGING_KUBECONFIG ]] ||
      fail "Supply the dedicated staging kubeconfig"
    [[ -f $operator_values ]] || fail "Supply the reviewed staging values file"
    staging_context=$(kubectl --kubeconfig "$DEALFLOW_STAGING_KUBECONFIG" config current-context)
    [[ $staging_context == dealflow-staging ]] || fail "Expected explicit dealflow-staging context"
    k=(kubectl --kubeconfig "$DEALFLOW_STAGING_KUBECONFIG" --context "$staging_context" -n dealflow-staging)
    h=(helm --kubeconfig "$DEALFLOW_STAGING_KUBECONFIG" --kube-context "$staging_context" -n dealflow-staging)
    ;;
  *) fail 'Usage: operate.sh {migrate|deploy|validate|rollback} {local|staging} [VALUES] [APPROVED.json] [REVISION schema-compatible]' ;;
esac
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
[[ -f $operator_values ]] || fail "Environment values file unavailable"
cp "$operator_values" "$scratch/operator-values"
"$root/scripts/kubernetes/verify-release.sh" "$record" > "$scratch/record.json"
jq --arg environment "$environment" '{release:., environment:$environment, migration:{enabled:false}}'   "$scratch/record.json" > "$scratch/release-values.json"
values=(-f "$chart/values-$environment.yaml" -f "$scratch/operator-values" -f "$scratch/release-values.json")
# Only an isolated ARM64 fixture can use a child directly. CRI cannot choose
# it from an AMD64-only index on ARM64. Authenticate the parent before deriving it.
resolve_scanner_child() {
  local index leaf
  index=$(jq -er '.images.clamav' "$scratch/record.json")
  docker buildx imagetools inspect --raw "$index" > "$scratch/clamav-index.json"
  [[ sha256:$(sha256 "$scratch/clamav-index.json") == "${index#*@}" ]] ||
    fail "Scanner index checksum mismatch"
  leaf=$(jq -er '[.manifests[] | select(.platform.os=="linux" and .platform.architecture=="amd64") | .digest] |
    if length==1 then .[0] | select(test("^sha256:[a-f0-9]{64}$")) else error("Expected one AMD64 child") end' "$scratch/clamav-index.json")
  printf '%s@%s\n' "${index%@*}" "$leaf"
}

values+=(--set-string scanner.emulatedImage=)
if [[ $environment == local && $action == deploy ]]; then
  preload_checksum=$(cat "$root/kube/local/neon-endpoint.mjs" "$root/kube/local/arcjet-fixture.mjs" |
    openssl dgst -sha256 -r | awk '{print $1}')
  values+=(--set-string "fixture.preloadChecksum=$preload_checksum")
  architecture=$(local_node_architecture)
  rendered=$("${h[@]}" template dealflow "$chart" "${values[@]}")
  if [[ $architecture == arm64 ]] && grep -Fxq 'kind: StatefulSet' <<< "$rendered"; then
    emulated_image=$(resolve_scanner_child)
    values+=(--set-string "scanner.emulatedImage=$emulated_image")
  fi
fi
prepare_migration() {
  local commit target migration_secret credential_revision
  commit=$(jq -er .commit "$scratch/record.json")
  node "$root/scripts/kubernetes/migration-bundle.mjs" "$commit" > "$scratch/migrate.sql"
  bundle_sha=$(sha256 "$scratch/migrate.sql")
  if [[ $environment == local ]]; then
    # The disposable database uses emptyDir. A replacement pod must rerun the SQL.
    target=$("${k[@]}" get pods -l dealflow.io/fixture=postgres -o json | jq -er '
      [.items[] | select(.metadata.deletionTimestamp == null and
        any(.status.conditions[]?; .type == "Ready" and .status == "True"))] |
      if length == 1 then .[0].metadata.uid else error("Expected one ready fixture database") end')
  else
    target=$("${k[@]}" get namespace dealflow-staging -o 'jsonpath={.metadata.uid}')
  fi
  # A completed Job must not authorize a newly bound or rotated database credential.
  # Resolve the reference using Helm, then bind metadata only, never its values.
  migration_secret=$("${h[@]}" template dealflow "$chart" "${values[@]}" --show-only templates/migration.yaml \
    --set migration.enabled=true --set-string migration.bundleSha="$bundle_sha" \
    --set-string migration.targetRevision="$bundle_sha" --set-file migration.sql="$scratch/migrate.sql" |
    "${k[@]}" create --dry-run=client -f - -o json |
    jq -res '[.[] | select(.kind=="Job") | .spec.template.spec.containers[0].env[] | select(.name=="PGHOST") | .valueFrom.secretKeyRef.name] | if length==1 then .[0] else error("Expected one migration Secret reference") end')
  credential_revision=$("${k[@]}" get secret "$migration_secret" -o 'jsonpath={.metadata.uid}:{.metadata.resourceVersion}')
  [[ -n $credential_revision ]] || fail "Migration credential metadata is unavailable"
  target_revision=$(printf '%s:%s' "$target" "$credential_revision" | openssl dgst -sha256 -r | awk '{print $1}')
  "${h[@]}" template dealflow "$chart" "${values[@]}" --show-only templates/migration.yaml \
    --set migration.enabled=true --set-string migration.bundleSha="$bundle_sha" \
    --set-string migration.targetRevision="$target_revision" \
    --set-file migration.sql="$scratch/migrate.sql" > "$scratch/migration.yaml"
  "${k[@]}" create --dry-run=client -f "$scratch/migration.yaml" -o json |
    jq -ces '[.[] | select(.kind=="Job")] | if length==1 then .[0] else error("Expected one migration Job") end' \
    > "$scratch/migration-job.json"
  job=$(jq -er '.metadata.name' "$scratch/migration-job.json")
}

require_restricted_namespace() {
  local enforce
  # Resolve the selected namespace without depending on the caller's current context.
  local namespace=dealflow-staging
  [[ $environment != local ]] || namespace=dealflow-test
  enforce=$("${k[@]}" get namespace "$namespace" -o 'jsonpath={.metadata.labels.pod-security\.kubernetes\.io/enforce}')
  [[ $enforce == restricted ]] || fail "The target namespace must enforce restricted Pod Security"
}

require_migration() {
  "${k[@]}" get job "$job" -o json | jq -e --slurpfile expected "$scratch/migration-job.json" '
    .metadata.annotations["dealflow.io/migration-sha256"] == $expected[0].metadata.annotations["dealflow.io/migration-sha256"] and
    .metadata.annotations["dealflow.io/migration-target"] == $expected[0].metadata.annotations["dealflow.io/migration-target"] and
    .spec.template.spec.containers[0].image == $expected[0].spec.template.spec.containers[0].image and
    any(.status.conditions[]?; .type == "Complete" and .status == "True")
  ' >/dev/null || fail "A successful migration Job for this verified bundle and target is required"
}

reconcile_backend_replicas() {
  local expected current autoscaler
  expected=$("${h[@]}" get values dealflow --all -o json |
    jq -r '.backend | select(.hpa.enabled == false) | .replicas')
  [[ -n $expected ]] || return 0
  autoscaler=$("${k[@]}" get hpa dealflow-backend --ignore-not-found -o name)
  [[ -z $autoscaler ]] || fail "The static replica count requires the release autoscaler to be removed"
  current=$("${k[@]}" get deployment dealflow-backend -o 'jsonpath={.spec.replicas}')
  # A final HPA reconciliation can overwrite Helm's static count during removal.
  if [[ $current != "$expected" ]]; then
    "${k[@]}" scale deployment/dealflow-backend --current-replicas="$current" --replicas="$expected"
  fi
}

validate() {
  local scanner
  for component in frontend backend worker; do
    "${k[@]}" rollout status "deployment/dealflow-$component" --timeout=180s
  done
  scanner=$("${k[@]}" get statefulset dealflow-clamav --ignore-not-found -o name)
  if [[ -n $scanner ]]; then
    "${k[@]}" rollout status "$scanner" --timeout=240s
  fi
  "${h[@]}" test dealflow --timeout 120s
}

verify_revision_images() {
  local emulated
  "${h[@]}" get values dealflow --revision "$revision" -o json > "$scratch/revision.json"
  jq -e --slurpfile approved "$scratch/record.json" --arg environment "$environment" '
    .release == $approved[0] and .environment == $environment and .migration.enabled == false
  ' "$scratch/revision.json" >/dev/null || fail "Selected revision does not match the verified release and environment"
  emulated=$(jq -er '.scanner.emulatedImage // ""' "$scratch/revision.json")
  if [[ -n $emulated ]]; then
    [[ $environment == local && $emulated == "$(resolve_scanner_child)" ]] ||
      fail "Rollback contains an unapproved scanner child"
  fi
  {
    "${h[@]}" get manifest dealflow --revision "$revision"
    printf '\n---\n'
    "${h[@]}" get hooks dealflow --revision "$revision"
  } | "${k[@]}" create --dry-run=client --validate=ignore -f - -o json |
    jq -es --slurpfile approved "$scratch/record.json" --arg emulated "$emulated" '
      $approved[0].images as $images |
      def workloads: select(.kind=="Deployment" or .kind=="StatefulSet" or .kind=="Job");
      def image_for($resource):
        if $resource.kind == "StatefulSet" and $resource.metadata.name == "dealflow-clamav" then
          if $emulated == "" then $images.clamav else $emulated end
        elif $resource.kind == "Deployment" and $resource.metadata.name == "dealflow-frontend" then $images.frontend
        elif ($resource.kind == "Deployment" and (["dealflow-backend","dealflow-worker"] | index($resource.metadata.name) != null)) or
          ($resource.kind == "Job" and $resource.metadata.annotations["helm.sh/hook"] == "test" and $resource.metadata.name == "dealflow-test")
        then $images.backend
        else null end;
      all(.[]; .kind as $kind | ["ConfigMap","ServiceAccount","NetworkPolicy","Service","Ingress",
        "HorizontalPodAutoscaler","PodDisruptionBudget","Deployment","StatefulSet","Job","ExternalSecret"] | index($kind) != null) and
      ([.[] | select(.kind=="Deployment") | .metadata.name] | sort) == ["dealflow-backend","dealflow-frontend","dealflow-worker"] and
      all(.[] | workloads; image_for(.) as $expected |
        (.spec.template.spec | [.containers[]?, .initContainers[]?, .ephemeralContainers[]?]) as $containers |
        $expected != null and ($containers | length > 0) and all($containers[]; .image == $expected))
    ' >/dev/null || fail "Rollback contains an unexpected resource or unapproved workload image"
}

require_restricted_namespace
if [[ $environment == staging ]]; then
  "${k[@]}" get validatingadmissionpolicybinding dealflow-workload-security -o json |
    jq -e '.spec.policyName=="dealflow-workload-security" and .spec.validationActions==["Deny"]' >/dev/null ||
    fail "Enforced workload admission is required in staging"
  "${k[@]}" get imagevalidatingpolicy dealflow-image-signatures -o json > "$scratch/admission.json"
  jq -e --rawfile key "$root/security/cosign.pub" '
    .status.conditionStatus.ready==true and .spec.failurePolicy=="Fail" and .spec.validationActions==["Deny"] and
    .spec.validationConfigurations.required==true and .spec.validationConfigurations.verifyDigest==true and
    .spec.attestors[0].cosign.key.data==$key
  ' "$scratch/admission.json" >/dev/null || fail "Ready fail-closed signature admission with the approved key is required"
fi
# Helm's client-side merge allows the chart to reclaim the replica count when
# removing an HPA, which writes that field using the scale subresource.
case "$action" in
  migrate)
    prepare_migration
    "${k[@]}" apply --server-side -f "$scratch/migration.yaml"
    # Check either terminal condition so a failure does not consume the whole deadline.
    for ((attempt=0; attempt<105; attempt++)); do
      state=$("${k[@]}" get job "$job" -o json | jq -r '
        [.status.conditions[]? | select(.status=="True") | .type] | last // ""')
      case "$state" in
        Complete) require_migration; printf '%s\n' "Verified migration completed"; exit 0 ;;
        Failed) fail "Migration Job failed. Review the isolated target and DB state before retrying." ;;
      esac
      sleep 3
    done
    fail "Migration Job did not reach a terminal state"
    ;;
  deploy)
    prepare_migration
    require_migration
    "${h[@]}" upgrade --install dealflow "$chart" "${values[@]}" --server-side=false --rollback-on-failure --wait --timeout 8m --history-max 10
    reconcile_backend_replicas
    validate
    ;;
  validate) validate ;;
  rollback)
    revision=${5:-}
    [[ $revision =~ ^[1-9][0-9]*$ && ${6:-} == schema-compatible ]] ||
      fail "Pass the reviewed revision and the schema-compatible confirmation"
    verify_revision_images
    "${h[@]}" rollback dealflow "$revision" --server-side=false --wait --cleanup-on-fail --timeout 8m
    reconcile_backend_replicas
    validate
    ;;
  *) fail "Unknown operation" ;;
esac
