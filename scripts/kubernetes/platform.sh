#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mode=${1:-render}
if [[ $mode == install ]]; then
  local_target
  [[ $(local_node_architecture) == amd64 ]] || fail "Full admission integration requires native AMD64; the ARM64 application-only fixture uses an emulated scanner child"
  docker info --format '{{.MemTotal}}' | awk '$1 >= 6442450944 { enough=1 } END { exit !enough }' ||
    fail "Patched controller builds and the full integration suite require at least 6 GiB allocated to Docker"
  if "${k[@]}" get crd clusterpolicies.kyverno.io >/dev/null 2>&1; then
    [[ $("${k[@]}" get clusterpolicies -o json | jq '.items|length') == 0 ]] || fail 'Migrate legacy policies before installing current Kyverno'
  fi
  # Rebuild vulnerable upstream binaries locally; these images are never pushed.
  export DEALFLOW_SCAN_LOCAL_IMAGES=1
  admission_image=$(load_local_image dealflow-local/kube-kyverno "$root/kube/local/kyverno.Dockerfile" "$scratch" admission)
  init_image=$(load_local_image dealflow-local/kube-kyvernopre "$root/kube/local/kyverno.Dockerfile" "$scratch" init)
fi
for controller in kyverno external-secrets; do
  url=$(jq -er --arg c "$controller" '.charts[$c].url' "$root/kube/platform/lock.json")
  expected=$(jq -er --arg c "$controller" '.charts[$c].sha256' "$root/kube/platform/lock.json")
  curl -fsSL --retry 3 "$url" -o "$scratch/chart.tgz"
  [[ $(sha256 "$scratch/chart.tgz") == "$expected" ]] || fail "Platform chart checksum mismatch"
  if [[ $mode == install ]]; then
    overrides=()
    if [[ $controller == kyverno ]]; then
      if [[ ${DEALFLOW_MULTINODE:-0} != 1 ]]; then
        overrides+=(--set admissionController.replicas=1 --set admissionController.podDisruptionBudget.enabled=false)
      fi
      overrides+=(--set-string admissionController.container.image.registry=docker.io
        --set-string admissionController.container.image.repository=dealflow-local/kube-kyverno
        --set-string "admissionController.container.image.tag=${admission_image##*:}"
        --set-string admissionController.initContainer.image.registry=docker.io
        --set-string admissionController.initContainer.image.repository=dealflow-local/kube-kyvernopre
        --set-string "admissionController.initContainer.image.tag=${init_image##*:}")
    fi
    "${k[@]}" create namespace "$controller" --dry-run=client -o yaml | "${k[@]}" apply -f - >/dev/null
    "${k[@]}" label namespace "$controller" pod-security.kubernetes.io/enforce=restricted --overwrite >/dev/null
    "${h[@]}" upgrade --install "$controller" "$scratch/chart.tgz" -n "$controller" \
      -f "$root/kube/platform/$controller.yaml" ${overrides[@]+"${overrides[@]}"} \
      --rollback-on-failure --wait --timeout 5m >/dev/null
  elif [[ $mode == render ]]; then
    helm template --skip-tests "$controller" "$scratch/chart.tgz" -n "$controller" -f "$root/kube/platform/$controller.yaml"
  elif [[ $mode == scan ]]; then
    : # Scan all pinned images below, once both chart archives have been authenticated.
  else fail 'Usage: platform.sh {render|install|scan}'; fi
done
if [[ $mode == scan ]]; then
  # Admission/init binaries are rebuilt and scanned by install. Readiness checker is an unused Helm test hook.
  jq -r '.images | to_entries[] | select(.key | test("external-secrets")) | (.key | split(":")[0])+"@"+.value'  "$root/kube/platform/lock.json" |
    while IFS= read -r image; do
      trivy image --cache-backend memory --image-src remote --scanners vuln --no-progress \
        --severity HIGH,CRITICAL --exit-code 1 "$image"
    done
fi
if [[ $mode == install ]]; then
  node "$root/scripts/kubernetes/platform-network.mjs" "$local_config" |
    kubectl --kubeconfig "$local_config" --context kind-dealflow-test apply -f - >/dev/null
fi
