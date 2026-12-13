#!/usr/bin/env bash
set +x
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
# Explicit rotation owns the selected pull Secret fields, including legacy bootstrap ownership.
mode=${1:-desktop}
name=${2:-dealflow-ghcr}
[[ $name =~ ^[a-z][a-z0-9-]*$ ]] || fail "Invalid Secret name"
case "$mode" in
  desktop)
    config="${DOCKER_CONFIG:-$HOME/.docker}/config.json"
    [[ -r $config ]] || fail "Docker credential helper configuration is missing"
    helper=$(jq -er '.credHelpers["ghcr.io"] // .credsStore | select(test("^[a-zA-Z0-9_-]+$"))' "$config") ||
      fail "Configure a Docker credential helper or supply scoped credentials through stdin"
    command -v "docker-credential-$helper" >/dev/null || fail "Docker credential helper unavailable"
    printf 'ghcr.io\n' | "docker-credential-$helper" get 2>/dev/null ;;
  stdin)
    cat ;;
  *) fail 'Usage: registry-secret.sh {desktop|stdin} [NEW_SECRET_NAME]' ;;
esac | jq -ce --arg name "$name" '
  select((.Username | type == "string" and length > 0) and (.Secret | type == "string" and length > 0)) |
  {apiVersion:"v1", kind:"Secret", metadata:{name:$name}, type:"kubernetes.io/dockerconfigjson",
   data:{".dockerconfigjson":({auths:{"ghcr.io":{auth:([.Username,.Secret] | join(":") | @base64)}}} | tojson | @base64)}}
' 2>/dev/null | "${k[@]}" apply --server-side --force-conflicts --field-manager=dealflow-registry -f - >/dev/null 2>&1 ||
  fail "Could not create the pull Secret. Check scoped read-only credentials."
printf '%s\n' "GHCR pull Secret reconciled"

if "${k[@]}" get namespace kyverno >/dev/null 2>&1; then
  "${k[@]}" get secret "$name" -o json | jq '{apiVersion,kind,type,data,metadata:{name:"dealflow-ghcr",namespace:"kyverno"}}' |
    "${k[@]}" -n kyverno apply --server-side --force-conflicts --field-manager=dealflow-registry -f - >/dev/null 2>&1 ||
    fail "Could not rotate the admission registry credential"
fi
