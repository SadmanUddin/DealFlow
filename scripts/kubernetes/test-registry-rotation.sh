#!/usr/bin/env bash
set +x
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
umask 077
scratch=$(mktemp -d)
probe=dealflow-registry-rotation-probe
created=0
cleanup() {
 if [[ $created == 1 ]]; then
   "${k[@]}" delete secret "$probe" --ignore-not-found >/dev/null 2>&1 || true
   "${k[@]}" -n kyverno delete secret dealflow-ghcr --ignore-not-found >/dev/null 2>&1 || true
 fi
 rm -rf -- "$scratch"
}
trap cleanup EXIT
"${h[@]}" get values dealflow -o json | jq -e '.environment=="local" and .fixture.enabled' >/dev/null
"${k[@]}" get namespace kyverno >/dev/null
[[ -z $("${k[@]}" -n kyverno get secret dealflow-ghcr --ignore-not-found -o name) ]] || fail 'Do not overwrite existing controller credentials during the synthetic probe'
[[ -z $("${k[@]}" get secret "$probe" --ignore-not-found -o name) ]] || fail 'Probe Secret already exists'
printf '%s' '{"auths":{"ghcr.io":{"auth":"c3ludGhldGljOm9sZA=="}}}' |
 "${k[@]}" create secret generic "$probe" --type=kubernetes.io/dockerconfigjson --from-file=.dockerconfigjson=/dev/stdin >/dev/null
created=1
printf '%s' '{"Username":"synthetic","Secret":"synthetic-new-credential"}' |
 "$root/scripts/kubernetes/registry-secret.sh" stdin "$probe" > "$scratch/result" 2>&1
"${k[@]}" get secret "$probe" -o json > "$scratch/application"
"${k[@]}" -n kyverno get secret dealflow-ghcr -o json > "$scratch/controller"
jq -e --slurpfile controller "$scratch/controller" '.data == $controller[0].data' "$scratch/application" >/dev/null
jq -er '.data[".dockerconfigjson"] | @base64d | fromjson | .auths["ghcr.io"].auth | @base64d | .=="synthetic:synthetic-new-credential"' "$scratch/application" >/dev/null
printf '%s\n' 'Synthetic legacy Secret rotation updated both namespaces without exposing credentials'
