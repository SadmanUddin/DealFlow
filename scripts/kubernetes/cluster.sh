#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
node_image=kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0

require_tools() {
  for tool in docker kind kubectl helm cosign jq curl node openssl; do
    command -v "$tool" >/dev/null || fail "Missing $tool"
  done
  if [[ ${DEALFLOW_SCAN_LOCAL_IMAGES:-0} == 1 ]]; then
    command -v trivy >/dev/null || fail "Missing trivy"
  fi
  docker info --format 'Docker server architecture={{.Architecture}} cpus={{.NCPU}} memory_bytes={{.MemTotal}}'
  docker info --format '{{.MemTotal}}' | awk '$1 >= 3758096384 { enough=1 } END { exit !enough }' ||
    fail "Allocate at least 3.5 GiB to Docker for the isolated cluster"
  kind version
  kubectl version --client
  helm version --short
}
fetch() {
  local url=$1 checksum=$2 destination=$3
  if ! curl -fsSL --retry 3 "$url" -o "$destination" || [[ $(sha256 "$destination") != "$checksum" ]]; then
    fail "Could not authenticate pinned bootstrap manifest"
  fi
}
case "${1:-}" in
  prerequisites) require_tools ;;
  create)
    require_tools
    umask 077
    mkdir -p "$(dirname "$local_config")"
    [[ ! -e $local_config ]] || fail "Dedicated kubeconfig already exists"
    if grep -Fxq dealflow-test <<< "$(kind get clusters 2>/dev/null)"; then
      fail "DealFlow test cluster already exists"
    fi
    kind_config="$root/kube/local/kind.yaml"
    if [[ ${DEALFLOW_MULTINODE:-0} == 1 ]]; then
      docker info --format '{{.MemTotal}}' | awk '$1 >= 6442450944 { enough=1 } END { exit !enough }' ||
        fail "Multi-node tests require at least 6 GiB allocated to Docker"
      kind_config="$root/kube/local/kind-multinode.yaml"
    fi
    kind create cluster --name dealflow-test --config "$kind_config" --image "$node_image" --kubeconfig "$local_config"
    "$root/scripts/kubernetes/cluster.sh" addons
    ;;
  addons)
    local_target
    scratch=$(mktemp -d)
    trap 'rm -rf -- "$scratch"' EXIT
    fetch https://raw.githubusercontent.com/projectcalico/calico/v3.33.1/manifests/calico.yaml \
      3368e62807b949438842e31f46c9b6df741731b4c755d0a622dd062b2cb20495 "$scratch/calico.yaml"
    "${k[@]}" -n kube-system apply -f "$scratch/calico.yaml" >/dev/null
    "${k[@]}" wait --for=condition=Ready nodes --all --timeout=240s
    for ns in dealflow-test dealflow-ingress; do
      "${k[@]}" create namespace "$ns" --dry-run=client -o yaml | "${k[@]}" apply -f - >/dev/null
      "${k[@]}" label namespace "$ns" pod-security.kubernetes.io/enforce=restricted \
        pod-security.kubernetes.io/enforce-version=v1.35 \
        pod-security.kubernetes.io/audit=restricted pod-security.kubernetes.io/warn=restricted --overwrite >/dev/null
    done
    fetch https://traefik.github.io/charts/traefik/traefik-43.2.0.tgz \
      986772bf983897d8caef5bbe0e1b0672d14ab3fcf5ab74ff5c21be69307ada71 "$scratch/traefik.tgz"
    ingress_image=$(load_local_image dealflow-local/kube-traefik "$root/kube/local/traefik.Dockerfile" "$scratch")
    "${h[@]}" upgrade --install dealflow-ingress "$scratch/traefik.tgz" \
      --skip-crds -n dealflow-ingress -f "$root/kube/local/traefik.yaml" \
      --set-string "image.tag=${ingress_image##*:}" --wait --timeout 180s
    fetch https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.9.1/components.yaml \
      3c7f57cdbee0f57fb0259a150e8f6d6cb4f29d72d1aa5dce8803151dd6d4c2a1 "$scratch/metrics.yaml"
    # Local kubelets have self-signed serving certificates.
    sed '/- --kubelet-use-node-status-port/a\
        - --kubelet-insecure-tls
' "$scratch/metrics.yaml" > "$scratch/metrics-kind.yaml"
    "${k[@]}" -n kube-system apply -f "$scratch/metrics-kind.yaml" >/dev/null
    "${k[@]}" -n kube-system rollout status deployment/metrics-server --timeout=180s
    ;;
  cleanup)
    [[ ${2:-} == dealflow-test ]] || fail "Pass cleanup dealflow-test to delete the disposable cluster and its storage"
    local_cluster
    kind delete cluster --name dealflow-test --kubeconfig "$local_config"
    rm -f -- "$local_config"
    ;;
  *) fail 'Usage: cluster.sh {prerequisites|create|addons|cleanup dealflow-test}' ;;
esac
