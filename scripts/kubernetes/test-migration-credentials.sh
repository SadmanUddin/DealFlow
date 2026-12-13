#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
local_target
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
"${h[@]}" get values dealflow -o json | jq -e '.environment=="local" and .fixture.enabled' >/dev/null || fail 'Isolated fixtures required'
"$root/scripts/kubernetes/operate.sh" migrate local
# Metadata revisions exercise the same approval invalidation as credential rotation,
# without disrupting the disposable PostgreSQL role's active password.
"${k[@]}" annotate secret dealflow-migration "dealflow.io/rotation-probe=$(openssl rand -hex 8)" --overwrite >/dev/null
if "$root/scripts/kubernetes/operate.sh" deploy local > "$scratch/rejected.log" 2>&1; then
  fail 'Deployment accepted a migration approval from an earlier credential revision'
fi
grep -Fq 'A successful migration Job for this verified bundle and target is required' "$scratch/rejected.log" ||
  fail 'Deployment failed for an unexpected reason'
"$root/scripts/kubernetes/operate.sh" migrate local
"$root/scripts/kubernetes/operate.sh" deploy local
printf '%s\n' 'Migration credential revision invalidated stale approval and required a successful new verification'
