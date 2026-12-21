#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # These variables are used by callers.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
chart="$root/kube/helm/dealflow"
release_record="$root/kube/approved-v1.1.2.json"
local_config=${DEALFLOW_KUBECONFIG:-"${XDG_STATE_HOME:-$HOME/.local/state}/dealflow-kubernetes/kubeconfig"}

fail() { printf '%s\n' "$*" >&2; exit 1; }
sha256() { openssl dgst -sha256 -r "$1" | awk '{print $1}'; }

check_release_approval() {
  local record=$1
  local expected=b11e86e84498898821d40a91d34f13c7fa8a27baa6cbe7e4738841582acbf02f
  local key_sha=391ca511d0ab929c40b31fa65da7d0f266898c62c1c468a003621133e90c0ec7
  [[ $(sha256 "$record") == "$expected" ]] || fail "Release record does not match the recorded approval"
  [[ $(sha256 "$root/security/cosign.pub") == "$key_sha" ]] || fail "Unexpected Cosign trust anchor"
  jq -e -f "$root/scripts/release-record.jq" "$record" >/dev/null || fail "Invalid release schema"
}

local_cluster() {
  [[ -f $local_config ]] || fail "DealFlow kubeconfig is missing"
  local context server
  context=$(kubectl --kubeconfig "$local_config" config current-context)
  [[ $context == kind-dealflow-test ]] || fail "Expected kind-dealflow-test in the dedicated kubeconfig"
  server=$(kubectl --kubeconfig "$local_config" config view --minify -o 'jsonpath={.clusters[0].cluster.server}')
  [[ $server =~ ^https://127\.0\.0\.1:[0-9]+$ ]] || fail "Expected a loopback API server for the dedicated Kind cluster"
}

local_target() {
  local_cluster
  k=(kubectl --kubeconfig "$local_config" --context kind-dealflow-test -n dealflow-test)
  h=(helm --kubeconfig "$local_config" --kube-context kind-dealflow-test -n dealflow-test)
}

local_node_architecture() {
  "${k[@]}" get nodes -o json | jq -er '
    [.items[].status.nodeInfo.architecture] | unique |
    if length==1 and (.[0]=="amd64" or .[0]=="arm64") then .[0]
    else error("Expected one supported Kind node architecture") end'
}

load_local_image() {
  local name=$1 dockerfile=$2 context=$3 architecture image_sha image severity=HIGH,CRITICAL
  local build_options=()
  # PostgreSQL's OS repositories change independently of its pinned base image.
  if [[ $name == dealflow-local/kube-postgres ]]; then build_options+=(--no-cache); fi
  if [[ -n ${4:-} ]]; then build_options+=(--target "$4"); fi
  architecture=$(local_node_architecture) || return
  docker build ${build_options[@]+"${build_options[@]}"} --provenance=false --platform "linux/$architecture" -f "$dockerfile" -t "$name:dev" "$context" >&2 || return
  image_sha=$(docker image inspect "$name:dev" --format '{{.Id}}') || return
  image="$name:${image_sha#sha256:}"
  docker tag "$name:dev" "$image" || return
  if [[ ${DEALFLOW_SCAN_LOCAL_IMAGES:-0} == 1 ]]; then
    case "$name" in
      dealflow-local/kube-traefik|dealflow-local/kube-postgres) severity=UNKNOWN,$severity ;;
    esac
    trivy image --cache-backend memory --image-src docker --scanners vuln --no-progress \
      --table-mode detailed --severity "$severity" --exit-code 1 "$image" >&2 || return
  fi
  kind load docker-image --name dealflow-test "$image" >&2 || return
  printf '%s\n' "$image"
}
