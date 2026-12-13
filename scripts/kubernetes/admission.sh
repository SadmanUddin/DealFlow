#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
[[ $(local_node_architecture) == amd64 ]] || fail "Full admission integration requires native AMD64; the ARM64 application-only fixture uses an emulated scanner child"
check_release_approval "$release_record"
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# Admit only the exact, locally built fixture inventory already running in Kind.
"${k[@]}" get pods -A -o json | jq '[.items[].spec | (.containers[]?,.initContainers[]?) | .image |
  select(test("^(docker.io/)?dealflow-local/kube-(fixture|postgres|traefik):"))] | unique' > "$scratch/fixtures.json"
node "$root/scripts/kubernetes/admission-policy.mjs" "$scratch/fixtures.json" > "$scratch/policy.json"
# Private registry verification uses a dedicated read-only credential in the controller namespace.
"${k[@]}" get secret dealflow-ghcr -o json | jq '{apiVersion,kind,type,data,metadata:{name:"dealflow-ghcr",namespace:"kyverno"}}' |
  "${k[@]}" -n kyverno apply --server-side --field-manager=dealflow-registry -f - >/dev/null
"${k[@]}" apply -f "$scratch/policy.json"
"${k[@]}" wait --for=jsonpath='{.status.conditionStatus.ready}'=true imagevalidatingpolicy/dealflow-image-signatures --timeout=90s
# CEL type errors must not be hidden by failurePolicy=Fail.
"${k[@]}" get validatingadmissionpolicy dealflow-workload-security -o json |
  jq -e '(.status.typeChecking.expressionWarnings // [] | length) == 0' >/dev/null
