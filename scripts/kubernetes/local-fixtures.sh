#!/usr/bin/env bash
set +x
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
umask 077
password=$(openssl rand -hex 24)
jwt=$(openssl rand -hex 32)
# Only fixture credentials enter these manifests. Pipe them directly to Kubernetes.
if ! "${k[@]}" get secret dealflow-migration -o name >/dev/null 2>&1; then
  {
    printf 'PGHOST=dealflow-postgres\nPGDATABASE=dealflow_kube_test\nPGUSER=dealflow_fixture\n'
    printf 'PGPASSWORD=%s\n' "$password"
  } | "${k[@]}" create secret generic dealflow-migration --from-env-file=/dev/stdin >/dev/null
fi
if ! "${k[@]}" get secret dealflow-runtime -o name >/dev/null 2>&1; then
  {
    printf 'DATABASE_URL=postgresql://fixture:fixture@dealflow-postgres:5432/dealflow_kube_test\n'
    printf 'JWT_SECRET=%s\n' "$jwt"
    printf 'ARCJET_KEY=ajkey_test_dummy_not_a_real_credential\n'
    printf 'R2_ACCOUNT_ID=fixture\nR2_ACCESS_KEY_ID=fixture\nR2_SECRET_ACCESS_KEY=fixture\n'
  } | "${k[@]}" create secret generic dealflow-runtime --from-env-file=/dev/stdin >/dev/null
fi
unset password jwt
"${k[@]}" create configmap dealflow-fixture-preload --from-file="$root/kube/local/neon-endpoint.mjs" \
  --from-file="$root/kube/local/arcjet-fixture.mjs" --dry-run=client -o yaml |
  "${k[@]}" apply -f - >/dev/null
context=$(mktemp -d)
trap 'rm -rf -- "$context"' EXIT
cp "$root/kube/local/fixture/package.json" "$root/kube/local/fixture/package-lock.json" \
  "$root/kube/local/fixture.mjs" "$context/"
fixture_image=$(load_local_image dealflow-local/kube-fixture "$root/kube/local/fixture.Dockerfile" "$context")
postgres_image=$(load_local_image dealflow-local/kube-postgres "$root/kube/local/postgres.Dockerfile" "$context")
sed -e "s@image: dealflow-local/kube-fixture:dev@image: $fixture_image@" \
  -e "s@image: dealflow-local/kube-postgres:dev@image: $postgres_image@" "$root/kube/local/fixture.yaml" |
  "${k[@]}" apply -f -
"${k[@]}" rollout status deployment/dealflow-postgres --timeout=150s
"${k[@]}" rollout status deployment/dealflow-fixture --timeout=150s
