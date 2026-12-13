#!/usr/bin/env bash
set +x
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
"${h[@]}" get values dealflow -o json | jq -e '.environment=="local" and .fixture.enabled' >/dev/null || fail 'Isolated fixtures required'
# Kubernetes provider exercises the complete ESO reconciliation path without a cloud account.
# Only this namespace's synthetic runtime Secret is readable by the provider identity.
cat <<'YAML' | "${k[@]}" apply -f - >/dev/null
apiVersion: v1
kind: ServiceAccount
metadata:
  name: dealflow-secret-reader
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: dealflow-secret-reader
rules:
  - apiGroups: ['']
    resources: [secrets]
    resourceNames: [dealflow-synthetic-source]
    verbs: [get]
  - apiGroups: [authorization.k8s.io]
    resources: [selfsubjectrulesreviews]
    verbs: [create]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: dealflow-secret-reader
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: dealflow-secret-reader
subjects:
  - kind: ServiceAccount
    name: dealflow-secret-reader
    namespace: dealflow-test
YAML
"${k[@]}" create token dealflow-secret-reader --duration=1h | tr -d '\n' |
  "${k[@]}" create secret generic dealflow-eso-auth --from-file=token=/dev/stdin --dry-run=client -o json |
  "${k[@]}" apply --server-side -f - >/dev/null
"${k[@]}" get secret dealflow-runtime -o json |
  jq '{apiVersion,kind,data,metadata:{name:"dealflow-synthetic-source"}}' |
  "${k[@]}" apply --server-side -f - >/dev/null
cat <<'YAML' | "${k[@]}" apply -f - >/dev/null
apiVersion: external-secrets.io/v1
kind: SecretStore
metadata:
  name: dealflow-synthetic
spec:
  provider:
    kubernetes:
      remoteNamespace: dealflow-test
      server:
        url: https://kubernetes.default.svc
        caProvider:
          type: ConfigMap
          name: kube-root-ca.crt
          key: ca.crt
      auth:
        token:
          bearerToken:
            name: dealflow-eso-auth
            key: token
YAML
"${k[@]}" wait --for=condition=Ready secretstore/dealflow-synthetic --timeout=90s
cp "$root/kube/local/values-fixture.yaml" "$scratch/rotation.yaml"
cat >> "$scratch/rotation.yaml" <<'YAML'
externalSecrets:
  enabled: true
  storeName: dealflow-synthetic
  remoteKey: dealflow-synthetic-source
  refreshInterval: 5s
secretRevision: rotation-initial
YAML
"$root/scripts/kubernetes/operate.sh" deploy local "$scratch/rotation.yaml"
"${k[@]}" wait --for=condition=Ready externalsecret/dealflow-runtime --timeout=90s
before=$("${k[@]}" get secret dealflow-runtime -o 'jsonpath={.metadata.resourceVersion}')
# Rotate a synthetic JWT secret. Never put its value in argv, Helm values or logs.
openssl rand -hex 32 | tr -d '\n' |
  "${k[@]}" create secret generic dealflow-synthetic-source --from-file=JWT_SECRET=/dev/stdin --dry-run=client -o json |
  jq '{data:{JWT_SECRET:.data.JWT_SECRET}}' |
  "${k[@]}" patch secret dealflow-synthetic-source --type=merge --patch-file=/dev/stdin >/dev/null
for ((i=0;i<30;i++)); do
  after=$("${k[@]}" get secret dealflow-runtime -o 'jsonpath={.metadata.resourceVersion}')
  [[ $before == "$after" ]] || break
  sleep 2
done
[[ $before != "$after" ]] || fail 'ESO did not refresh the target Secret'
expected=$("${k[@]}" get secret dealflow-runtime -o json | jq -r '.data.JWT_SECRET' | openssl base64 -d -A | openssl dgst -sha256 -r | awk '{print $1}')
current=$("${k[@]}" exec deploy/dealflow-backend -- /usr/local/bin/node -e 'console.log(require("node:crypto").createHash("sha256").update(process.env.JWT_SECRET).digest("hex"))')
[[ $expected != "$current" ]] || fail 'Expected old environment before rollout'
sed 's/secretRevision: rotation-initial/secretRevision: rotation-updated/' "$scratch/rotation.yaml" > "$scratch/updated.yaml"
"$root/scripts/kubernetes/operate.sh" deploy local "$scratch/updated.yaml"
for component in backend worker; do
  current=$("${k[@]}" exec "deploy/dealflow-$component" -- /usr/local/bin/node -e 'console.log(require("node:crypto").createHash("sha256").update(process.env.JWT_SECRET).digest("hex"))')
  [[ $expected == "$current" ]] || fail 'Workload did not consume the rotated synthetic Secret'
done
printf '%s\n' 'ESO synthetic rotation, stable Secret references and explicit environment rollout passed'
