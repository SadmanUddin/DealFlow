#!/usr/bin/env bash
# shellcheck source=scripts/kubernetes/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cp "$release_record" "$scratch/approved.json"
check_release_approval "$scratch/approved.json"
jq '{release:., imagePullSecret:"dealflow-ghcr"}' "$scratch/approved.json" > "$scratch/release-values.json"
node "$root/scripts/kubernetes/migration-bundle.mjs" "$(jq -er .commit "$scratch/approved.json")" > "$scratch/migrate.sql"
bundle_sha=$(sha256 "$scratch/migrate.sql")
node "$root/scripts/kubernetes/admission-policy.mjs" > "$scratch/admission.json"
kubeconform -strict -summary -kubernetes-version 1.35.0 -skip ImageValidatingPolicy "$scratch/admission.json"
"$root/scripts/kubernetes/platform.sh" render > "$scratch/platform.yaml"
# Third-party CRDs are validated by the live API server during integration.
"$root/scripts/kubernetes/platform.sh" scan
shellcheck -x "$root"/scripts/kubernetes/*.sh
cd "$root"

for environment in local staging production; do
  values=(-f "$chart/values-$environment.yaml" -f "$scratch/release-values.json")
  if [[ $environment == local ]]; then
    values+=(-f kube/local/values-fixture.yaml)
  else
    values+=(-f kube/ci/managed-example.yaml)
  fi
  helm lint "$chart" --strict -n dealflow-test "${values[@]}"
  helm template dealflow "$chart" -n dealflow-test "${values[@]}" > "$scratch/$environment.yaml"
  # Claim templates are immutable across application releases.
  scanner=(helm template dealflow "$chart" -n dealflow-test "${values[@]}" --show-only templates/scanner.yaml)
  "${scanner[@]}" > "$scratch/scanner.yaml"
  "${scanner[@]}" --set-string release.version=99.0.0 > "$scratch/scanner-next.yaml"
  diff -u <(sed -n '/^  volumeClaimTemplates:/,$p' "$scratch/scanner.yaml") \
    <(sed -n '/^  volumeClaimTemplates:/,$p' "$scratch/scanner-next.yaml") \
    || fail "ClamAV claim template changes between release versions"
  helm template dealflow "$chart" -n dealflow-test "${values[@]}" --show-only templates/migration.yaml \
    --set migration.enabled=true --set-string migration.bundleSha="$bundle_sha" --set-string migration.targetRevision="$bundle_sha" \
    --set-file migration.sql="$scratch/migrate.sql" > "$scratch/$environment-migration.yaml"
done

kubeconform -strict -summary -kubernetes-version 1.35.0 "$scratch"/*-migration.yaml \
  "$scratch/local.yaml" "$scratch/staging.yaml" "$scratch/production.yaml" kube/local/fixture.yaml
if helm template dealflow "$chart" -f "$chart/values-production.yaml" -f "$scratch/release-values.json" >/dev/null 2>&1; then
  fail "Production rendered with missing mandatory settings"
fi
if helm template dealflow "$chart" -f "$chart/values-production.yaml" -f kube/ci/managed-example.yaml \
  -f "$scratch/release-values.json" --set release.images.backend=ghcr.io/sadmanuddin/dealflow-backend:latest >/dev/null 2>&1; then
  fail "Production accepted a mutable reference"
fi
if helm template dealflow "$chart" -f "$scratch/release-values.json" --set worker.replicas=2 >/dev/null 2>&1; then
  fail "Chart accepted worker scaling"
fi
jq '.run_id="1"' "$scratch/approved.json" > "$scratch/altered.json"
if scripts/kubernetes/verify-release.sh "$scratch/altered.json" >/dev/null 2>&1; then
  fail "Verifier accepted an altered approval"
fi

for rendered in production production-migration; do
  awk '/^[[:space:]]*image:/ {found++; gsub(/"/,"",$2); if ($2 !~ /@sha256:[a-f0-9]+$/ || length(substr($2,index($2,"@sha256:")+8)) != 64) exit 1}
    END {if (!found) exit 1}' "$scratch/$rendered.yaml" || fail "Mutable or missing production images"
done

migration_image=$(awk '$1=="image:" {gsub(/"/,"",$2); print $2}' "$scratch/production-migration.yaml")
for architecture in amd64 arm64; do
  trivy image --cache-backend memory --image-src remote --scanners vuln --no-progress \
    --platform "linux/$architecture" --severity UNKNOWN,HIGH,CRITICAL --exit-code 1 "$migration_image"
done

# Scan only deployment source and rendered YAML. Hide secret match contents.
scan_files=("$scratch/local.yaml" "$scratch/staging.yaml" "$scratch/production.yaml"
  "$scratch/local-migration.yaml" "$scratch/staging-migration.yaml" "$scratch/production-migration.yaml")
mkdir "$scratch/rendered"
cp "${scan_files[@]}" "$scratch/rendered/"
trivy config --quiet --severity HIGH,CRITICAL --exit-code 1 "$scratch/rendered"
for target in kube scripts/kubernetes .github/workflows/kubernetes.yml; do
  if ! trivy fs --quiet --scanners secret --exit-code 1 "$target" > "$scratch/secret-results" 2>&1; then
    fail "Secret scan failed for $target. Review securely without printing matches."
  fi
done
printf '%s\n' 'Kubernetes static validation passed'
